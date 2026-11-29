const express = require('express');
const db = require('../db/connection');
const { createCheckoutSession } = require('../services/stripeService');

const {
    requireAuth,
    requireClient
} = require('../middleware/auth');

const router = express.Router();

// Validate positive integer IDs
function isValidId(value) {
    return (
        (typeof value === 'number' ||
         typeof value === 'string') &&
        /^\d+$/.test(String(value)) &&
        Number.isInteger(Number(value)) &&
        Number(value) > 0 &&
        Number(value) <= 2147483647
    );
}

// Validate appointment date
function isValidDate(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value &&
        Number(value.slice(0, 4)) >= 1000
    );
}

// Standard booking error
function bookingError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// ==================================================
// POST /api/appointments
// Create appointment and Stripe Checkout
// ==================================================

router.post('/', requireAuth, requireClient, async (req, res) => {

    let connection;
    let transactionStarted = false;

    try {

        const {
            stylist_id,
            service_id,
            slot_id,
            appointment_date,
            start_time,
            notes = '',
            payment_method
        } = req.body || {};

        // Validate stylist and service
        if (
            !isValidId(stylist_id) ||
            !isValidId(service_id)
        ) {
            throw bookingError(
                400,
                'Invalid stylist or service ID'
            );
        }

        // Validate appointment date
        if (!isValidDate(appointment_date)) {
            throw bookingError(
                400,
                'Invalid appointment date'
            );
        }

        // Validate appointment time
        if (
            typeof start_time !== 'string' ||
            !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(start_time)
        ) {
            throw bookingError(
                400,
                'Invalid appointment start time'
            );
        }

        const normalizedTime = start_time.length === 5
            ? `${start_time}:00`
            : start_time;

        // Validate booking notes
        if (
            typeof notes !== 'string' ||
            notes.length > 500
        ) {
            throw bookingError(
                400,
                'Notes cannot exceed 500 characters'
            );
        }

        // Validate payment method
        if (!['cash', 'card'].includes(payment_method)) {
            throw bookingError(
                400,
                'Invalid payment method'
            );
        }

        const stylistId = Number(stylist_id);
        const serviceId = Number(service_id);
        const clientId = req.user.User_id;

        // Validate generated slot identifier
        const expectedSlotId =
            `${stylistId}_${appointment_date}_${normalizedTime}`;

        if (slot_id !== expectedSlotId) {
            throw bookingError(
                400,
                'Invalid appointment slot'
            );
        }

        const startDateTime =
            `${appointment_date} ${normalizedTime}`;

        connection = await db.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        // Lock stylist to prevent concurrent bookings
        const [stylists] = await connection.query(`
            SELECT Stylist_id
            FROM STYLIST
            WHERE Stylist_id = ?
            FOR UPDATE
        `, [stylistId]);

        if (stylists.length === 0) {
            throw bookingError(
                404,
                'Stylist not found'
            );
        }

        // Verify customer
        const [clients] = await connection.query(`
            SELECT Client_id
            FROM CLIENT
            WHERE Client_id = ?
            FOR UPDATE
        `, [clientId]);

        if (clients.length === 0) {
            throw bookingError(
                403,
                'Customer account not found'
            );
        }

        // Retrieve active service variant
        const [variants] = await connection.query(`
            SELECT
                Variant_id,
                Price,
                Duration_min,
                Deposit_amount
            FROM SERVICE_VARIANT
            WHERE Stylist_id = ?
                AND Service_id = ?
                AND Is_active = 1
            ORDER BY Price ASC, Variant_id ASC
            LIMIT 1
            FOR UPDATE
        `, [stylistId, serviceId]);

        if (variants.length === 0) {
            throw bookingError(
                404,
                'Service not offered by this stylist'
            );
        }

        const variant = variants[0];

        const variantId = variant.Variant_id;
        const price = variant.Price;
        const duration = Number(variant.Duration_min);
        const deposit = Number(variant.Deposit_amount || 0);

        const requiresDeposit = deposit > 0;

        // Validate deposit
        if (
            !Number.isFinite(deposit) ||
            deposit < 0 ||
            deposit > Number(price)
        ) {
            throw bookingError(
                500,
                'Invalid service deposit configuration'
            );
        }

        if (requiresDeposit && payment_method !== 'card') {
            throw bookingError(
                400,
                'A card deposit is required for this service'
            );
        }

        if (requiresDeposit && deposit < 0.50) {
            throw bookingError(
                500,
                'Service deposit is below the Stripe minimum'
            );
        }

        // Calculate appointment end time
        const [dateTimes] = await connection.query(`
            SELECT
                DATE_FORMAT(
                    TIMESTAMPADD(MINUTE, ?, ?),
                    '%Y-%m-%d %H:%i:%s'
                ) AS end_datetime,
                (? > NOW()) AS is_future
        `, [
            duration,
            startDateTime,
            startDateTime
        ]);

        const endDateTime = dateTimes[0].end_datetime;

        if (!dateTimes[0].is_future) {
            throw bookingError(
                409,
                'Appointment time is no longer available'
            );
        }

        // Check open availability
        const [openSlots] = await connection.query(`
            SELECT Stylist_id
            FROM TIME_SLOT
            WHERE Stylist_id = ?
                AND Slot_date = ?
                AND Status = 'open'
                AND TIMESTAMP(
                    Slot_date,
                    Start_time
                ) <= ?
                AND TIMESTAMP(
                    Slot_date,
                    End_time
                ) >= ?
                AND MOD(
                    TIMESTAMPDIFF(
                        SECOND,
                        TIMESTAMP(Slot_date, Start_time),
                        ?
                    ),
                    1800
                ) = 0
            FOR UPDATE
        `, [
            stylistId,
            appointment_date,
            startDateTime,
            endDateTime,
            startDateTime
        ]);

        if (openSlots.length === 0) {
            throw bookingError(
                409,
                'Selected appointment time is unavailable'
            );
        }

        // Check blocked availability
        const [blockedSlots] = await connection.query(`
            SELECT Stylist_id
            FROM TIME_SLOT
            WHERE Stylist_id = ?
                AND Status = 'blocked'
                AND TIMESTAMP(
                    Slot_date,
                    Start_time
                ) < ?
                AND TIMESTAMP(
                    Slot_date,
                    End_time
                ) > ?
            FOR UPDATE
        `, [
            stylistId,
            endDateTime,
            startDateTime
        ]);

        if (blockedSlots.length > 0) {
            throw bookingError(
                409,
                'Selected appointment time is blocked'
            );
        }

        // Prevent overlapping appointments
        const [existingAppointments] =
            await connection.query(`
                SELECT a.Appointment_id
                FROM APPOINTMENT a
                JOIN SERVICE_VARIANT sv
                    ON a.Variant_id = sv.Variant_id
                WHERE sv.Stylist_id = ?
                    AND a.Status <> 'cancelled'
                    AND a.Start_datetime < ?
                    AND a.End_datetime > ?
                FOR UPDATE
            `, [
                stylistId,
                endDateTime,
                startDateTime
            ]);

        if (existingAppointments.length > 0) {
            throw bookingError(
                409,
                'This appointment time has already been booked'
            );
        }

        // Create appointment reservation
        const [appointmentResult] = await connection.query(`
            INSERT INTO APPOINTMENT (
                Client_id,
                Variant_id,
                Start_datetime,
                End_datetime,
                Quoted_price,
                Status,
                Client_notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `, [
            clientId,
            variantId,
            startDateTime,
            endDateTime,
            price,
            requiresDeposit ? 'requested' : 'confirmed',
            notes.trim() || null
        ]);

        const appointmentId = appointmentResult.insertId;

        let checkoutUrl = null;

        // ==========================================
        // STRIPE DEPOSIT PAYMENT
        // ==========================================

        if (requiresDeposit) {

            // Retrieve service name
            const [services] = await connection.query(`
                SELECT Name
                FROM SERVICE
                WHERE Service_id = ?
            `, [serviceId]);

            // Generate Stripe Checkout Session
            const session = await createCheckoutSession({
                appointmentId,
                clientId,
                serviceName: services[0].Name,
                depositAmount: deposit
            });

            if (!session.url || !session.expires_at) {
                throw new Error(
                    'Stripe Checkout session is incomplete'
                );
            }

            checkoutUrl = session.url;

            // Store reservation expiration
            await connection.query(`
                UPDATE APPOINTMENT
                SET Reservation_expires_at = FROM_UNIXTIME(?)
                WHERE Appointment_id = ?
            `, [
                session.expires_at,
                appointmentId
            ]);

            // Create pending deposit payment
            await connection.query(`
                INSERT INTO PAYMENT (
                    Appointment_id,
                    Stripe_payment_id,
                    Stripe_checkout_session_id,
                    Payment_type,
                    Amount,
                    Currency,
                    Status,
                    Paid_at,
                    Payment_method
                )
                VALUES (
                    ?,
                    NULL,
                    ?,
                    'deposit',
                    ?,
                    'CAD',
                    'pending',
                    NULL,
                    'card'
                )
            `, [
                appointmentId,
                session.id,
                deposit
            ]);

        } else {

            // No deposit required
            // Remaining balance is paid at the salon
            await connection.query(`
                INSERT INTO PAYMENT (
                    Appointment_id,
                    Stripe_payment_id,
                    Payment_type,
                    Amount,
                    Currency,
                    Status,
                    Paid_at,
                    Payment_method
                )
                VALUES (
                    ?,
                    NULL,
                    'balance',
                    ?,
                    'CAD',
                    'pending',
                    NULL,
                    ?
                )
            `, [
                appointmentId,
                price,
                payment_method
            ]);
        }

        // Commit appointment and payment records
        await connection.commit();
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            data: {
                appointment_id: appointmentId,
                requires_payment: requiresDeposit,
                checkout_url: checkoutUrl,
                deposit_amount: deposit
            },
            message: requiresDeposit
                ? 'Appointment reserved. Complete your deposit payment.'
                : 'Appointment booked successfully'
        });

    } catch (error) {

        // Roll back unsuccessful booking
        if (connection && transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error(
                    'Rollback error:',
                    rollbackError.code
                );
            }
        }

        // Handle double-booking trigger
        if (
            error.sqlState === '45000' &&
            error.message.includes(
                'This stylist is already booked'
            )
        ) {

            return res.status(409).json({
                success: false,
                message: 'This appointment time has already been booked'
            });
        }

        // Handle database locking conflicts
        if (
            error.code === 'ER_LOCK_DEADLOCK' ||
            error.code === 'ER_LOCK_WAIT_TIMEOUT'
        ) {
            return res.status(503).json({
                success: false,
                message: 'Booking temporarily unavailable. Please try again.'
            });
        }

        if (error.status) {
            return res.status(error.status).json({
                success: false,
                message: error.message
            });
        }

        console.error(
            'Appointment booking error:',
            error.code || error.message
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to book appointment'
        });

    } finally {

        if (connection) {
            connection.release();
        }
    }
});

// ==================================================
// GET /api/appointments
// Retrieve appointments, payments and refunds
// ==================================================

router.get('/', requireAuth, requireClient, async (req, res) => {

    try {

        const [rows] = await db.query(`
            SELECT
                a.Appointment_id AS appointment_id,
                sv.Stylist_id AS stylist_id,
                s.Service_id AS service_id,

                CONCAT(
                    u.First_name,
                    ' ',
                    u.Last_name
                ) AS stylist_name,

                COALESCE(
                    sa.Name,
                    'Independent Stylist'
                ) AS salon_name,

                s.Name AS service_name,

                DATE_FORMAT(
                    a.Start_datetime,
                    '%Y-%m-%d'
                ) AS appointment_date,

                TIME_FORMAT(
                    a.Start_datetime,
                    '%H:%i:%s'
                ) AS start_time,

                a.Status AS status,
                a.Quoted_price AS price,

                COALESCE(
                    payments.deposit_paid,
                    0
                ) AS deposit_paid,

                COALESCE(
                    payments.amount_paid,
                    0
                ) AS amount_paid,

                COALESCE(
                    payments.refund_amount,
                    0
                ) AS refund_amount,

                COALESCE(
                    payments.refund_requested_amount,
                    0
                ) AS refund_requested_amount,

                CASE
                    WHEN payments.pending_refunds > 0
                        THEN 'pending'

                    WHEN payments.failed_refunds > 0
                        THEN 'failed'

                    WHEN payments.successful_refunds > 0
                        THEN 'succeeded'

                    ELSE 'not_applicable'
                END AS refund_status,

                CASE
                    WHEN a.Status = 'cancelled' THEN 0

                    ELSE GREATEST(
                        a.Quoted_price -
                        COALESCE(payments.amount_paid, 0),
                        0
                    )
                END AS remaining_balance,

                COALESCE(
                    (
                        SELECT p.Status
                        FROM PAYMENT p
                        WHERE p.Appointment_id = a.Appointment_id
                            AND p.Payment_type IN (
                                'deposit', 'balance'
                            )
                        ORDER BY p.Payment_id DESC
                        LIMIT 1
                    ),
                    'pending'
                ) AS payment_status,

                (
                    SELECT p.Payment_method
                    FROM PAYMENT p
                    WHERE p.Appointment_id = a.Appointment_id
                        AND p.Payment_type IN (
                            'deposit', 'balance'
                        )
                        AND p.Payment_method IS NOT NULL
                    ORDER BY p.Payment_id DESC
                    LIMIT 1
                ) AS payment_method,

                EXISTS(
                    SELECT 1
                    FROM REVIEW r
                    WHERE r.Appointment_id = a.Appointment_id
                ) AS has_review

            FROM APPOINTMENT a

            JOIN SERVICE_VARIANT sv
                ON a.Variant_id = sv.Variant_id

            JOIN SERVICE s
                ON sv.Service_id = s.Service_id

            JOIN STYLIST st
                ON sv.Stylist_id = st.Stylist_id

            JOIN USER_ACCOUNT u
                ON st.Stylist_id = u.User_id

            LEFT JOIN SALON sa
                ON st.Salon_id = sa.Salon_id

            LEFT JOIN (
                SELECT
                    Appointment_id,

                    SUM(
                        CASE
                            WHEN Status = 'succeeded'
                                AND Payment_type = 'deposit'
                            THEN Amount
                            ELSE 0
                        END
                    ) AS deposit_paid,

                    SUM(
                        CASE
                            WHEN Status = 'succeeded'
                                AND Payment_type IN (
                                    'deposit', 'balance'
                                )
                            THEN Amount

                            WHEN Status = 'succeeded'
                                AND Payment_type = 'refund'
                            THEN -Amount

                            ELSE 0
                        END
                    ) AS amount_paid,

                    SUM(
                        CASE
                            WHEN Payment_type = 'refund'
                                AND Status = 'succeeded'
                            THEN Amount
                            ELSE 0
                        END
                    ) AS refund_amount,

                    SUM(
                        CASE
                            WHEN Payment_type = 'refund'
                            THEN Amount
                            ELSE 0
                        END
                    ) AS refund_requested_amount,

                    SUM(
                        CASE
                            WHEN Payment_type = 'refund'
                                AND Status = 'pending'
                            THEN 1
                            ELSE 0
                        END
                    ) AS pending_refunds,

                    SUM(
                        CASE
                            WHEN Payment_type = 'refund'
                                AND Status = 'failed'
                            THEN 1
                            ELSE 0
                        END
                    ) AS failed_refunds,

                    SUM(
                        CASE
                            WHEN Payment_type = 'refund'
                                AND Status = 'succeeded'
                            THEN 1
                            ELSE 0
                        END
                    ) AS successful_refunds

                FROM PAYMENT
                GROUP BY Appointment_id

            ) payments
                ON a.Appointment_id = payments.Appointment_id

            WHERE a.Client_id = ?

            ORDER BY a.Start_datetime DESC

        `, [req.user.User_id]);

        return res.json({
            success: true,

            data: rows.map(row => ({
                ...row,

                price: Number(row.price),

                deposit_paid: Number(
                    row.deposit_paid
                ),

                amount_paid: Number(
                    row.amount_paid
                ),

                refund_amount: Number(
                    row.refund_amount
                ),

                refund_requested_amount: Number(
                    row.refund_requested_amount
                ),

                remaining_balance: Number(
                    row.remaining_balance
                ),

                has_review: Boolean(
                    row.has_review
                )
            }))
        });

    } catch (error) {

        console.error(
            'Appointment listing error:',
            error.code || error.message
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to retrieve appointments'
        });
    }
});

// ==================================================
// PUT /api/appointments/:id
// Reschedule appointment
// ==================================================

router.put('/:id', requireAuth, requireClient, async (req, res) => {

    let connection;
    let transactionStarted = false;

    try {

        const id = req.params.id;

        const {
            slot_id,
            appointment_date,
            start_time
        } = req.body || {};

        if (!isValidId(id) || !isValidDate(appointment_date)) {
            throw bookingError(
                400,
                'Invalid appointment or date'
            );
        }

        if (
            typeof start_time !== 'string' ||
            !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(start_time)
        ) {
            throw bookingError(
                400,
                'Invalid start time'
            );
        }

        const time = start_time.length === 5
            ? `${start_time}:00`
            : start_time;

        const start = `${appointment_date} ${time}`;
        const clientId = req.user.User_id;

        connection = await db.getConnection();

        // Verify appointment ownership
        const [owned] = await connection.query(`
            SELECT sv.Stylist_id
            FROM APPOINTMENT a
            JOIN SERVICE_VARIANT sv
                ON a.Variant_id = sv.Variant_id
            WHERE a.Appointment_id = ?
                AND a.Client_id = ?
        `, [id, clientId]);

        if (!owned.length) {
            throw bookingError(
                404,
                'Appointment not found'
            );
        }

        const stylistId = owned[0].Stylist_id;

        if (
            slot_id !==
            `${stylistId}_${appointment_date}_${time}`
        ) {
            throw bookingError(
                400,
                'Invalid appointment slot'
            );
        }

        await connection.beginTransaction();
        transactionStarted = true;

        // Lock stylist
        await connection.query(`
            SELECT Stylist_id
            FROM STYLIST
            WHERE Stylist_id = ?
            FOR UPDATE
        `, [stylistId]);

        const [appointments] = await connection.query(`
            SELECT
                a.Status,
                a.Reservation_expires_at,
                sv.Stylist_id,
                sv.Duration_min,
                (a.Start_datetime > NOW()) AS is_future
            FROM APPOINTMENT a
            JOIN SERVICE_VARIANT sv
                ON a.Variant_id = sv.Variant_id
            WHERE a.Appointment_id = ?
                AND a.Client_id = ?
            FOR UPDATE
        `, [id, clientId]);

        if (!appointments.length) {
            throw bookingError(
                404,
                'Appointment not found'
            );
        }

        const appointment = appointments[0];

        if (appointment.Stylist_id !== stylistId) {
            throw bookingError(
                409,
                'Appointment changed. Please retry.'
            );
        }

        // Prevent rescheduling during Stripe Checkout
        if (
            !['confirmed', 'requested'].includes(
                appointment.Status
            ) ||
            appointment.Reservation_expires_at !== null ||
            !appointment.is_future
        ) {
            throw bookingError(
                409,
                'Appointment cannot be rescheduled'
            );
        }

        // Calculate new appointment end time
        const [dates] = await connection.query(`
            SELECT
                DATE_FORMAT(
                    TIMESTAMPADD(MINUTE, ?, ?),
                    '%Y-%m-%d %H:%i:%s'
                ) AS end_time,
                (? > NOW()) AS is_future
        `, [
            appointment.Duration_min,
            start,
            start
        ]);

        if (!dates[0].is_future) {
            throw bookingError(
                409,
                'Select a future appointment time'
            );
        }

        const end = dates[0].end_time;

        // Check open availability
        const [slots] = await connection.query(`
            SELECT Stylist_id
            FROM TIME_SLOT
            WHERE Stylist_id = ?
                AND Slot_date = ?
                AND Status = 'open'
                AND TIMESTAMP(
                    Slot_date,
                    Start_time
                ) <= ?
                AND TIMESTAMP(
                    Slot_date,
                    End_time
                ) >= ?
                AND MOD(
                    TIMESTAMPDIFF(
                        SECOND,
                        TIMESTAMP(Slot_date, Start_time),
                        ?
                    ),
                    1800
                ) = 0
            FOR UPDATE
        `, [
            stylistId,
            appointment_date,
            start,
            end,
            start
        ]);

        if (!slots.length) {
            throw bookingError(
                409,
                'Selected time is unavailable'
            );
        }

        // Check blocked periods
        const [blocked] = await connection.query(`
            SELECT Stylist_id
            FROM TIME_SLOT
            WHERE Stylist_id = ?
                AND Status = 'blocked'
                AND TIMESTAMP(
                    Slot_date,
                    Start_time
                ) < ?
                AND TIMESTAMP(
                    Slot_date,
                    End_time
                ) > ?
            FOR UPDATE
        `, [
            stylistId,
            end,
            start
        ]);

        if (blocked.length) {
            throw bookingError(
                409,
                'Selected time is blocked'
            );
        }

        // Check conflicting appointments
        const [conflicts] = await connection.query(`
            SELECT a.Appointment_id
            FROM APPOINTMENT a
            JOIN SERVICE_VARIANT sv
                ON a.Variant_id = sv.Variant_id
            WHERE sv.Stylist_id = ?
                AND a.Appointment_id <> ?
                AND a.Status <> 'cancelled'
                AND a.Start_datetime < ?
                AND a.End_datetime > ?
            FOR UPDATE
        `, [
            stylistId,
            id,
            end,
            start
        ]);

        if (conflicts.length) {
            throw bookingError(
                409,
                'This time has already been booked'
            );
        }

        // Update appointment
        await connection.query(`
            UPDATE APPOINTMENT
            SET Start_datetime = ?,
                End_datetime = ?
            WHERE Appointment_id = ?
                AND Client_id = ?
        `, [
            start,
            end,
            id,
            clientId
        ]);

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            data: {
                appointment_id: Number(id)
            },
            message: 'Appointment rescheduled successfully'
        });

    } catch (error) {

        if (connection && transactionStarted) {
            await connection.rollback().catch(() => {});
        }

        if (
            [
                'ER_LOCK_DEADLOCK',
                'ER_LOCK_WAIT_TIMEOUT'
            ].includes(error.code)
        ) {
            return res.status(503).json({
                success: false,
                message: 'Please try again'
            });
        }

        return res.status(error.status || 500).json({
            success: false,
            message: error.status
                ? error.message
                : 'Failed to reschedule appointment'
        });

    } finally {

        if (connection) {
            connection.release();
        }
    }
});

// ==================================================
// DELETE /api/appointments/:id
// Cancel appointment and process eligible refund
// ==================================================

router.delete('/:id', requireAuth, requireClient, async (req, res) => {

    const {
        createDepositRefund
    } = require('../services/stripeRefundService');

    const id = req.params.id;
    let connection;
    let refundJob = null;

    if (!isValidId(id)) {
        return res.status(400).json({
            success: false,
            message: 'Invalid appointment ID'
        });
    }

    try {

        connection = await db.getConnection();
        await connection.beginTransaction();

        // Verify ownership and lock the appointment
        const [appointments] = await connection.query(`
            SELECT
                Appointment_id,
                Client_id,
                Status,
                Reservation_expires_at,
                Start_datetime > NOW() AS can_cancel,
                Start_datetime >= DATE_ADD(
                    NOW(), INTERVAL 24 HOUR
                ) AS refund_eligible
            FROM APPOINTMENT
            WHERE Appointment_id = ?
                AND Client_id = ?
            FOR UPDATE
        `, [
            id,
            req.user.User_id
        ]);

        if (!appointments.length) {

            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: 'Appointment not found'
            });
        }

        const appointment = appointments[0];

        if (
            !['requested', 'confirmed'].includes(
                appointment.Status
            ) ||
            !appointment.can_cancel
        ) {

            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: 'Appointment cannot be cancelled'
            });
        }

        // Protect appointments with active Stripe Checkout
        if (appointment.Reservation_expires_at !== null) {

            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: 'Checkout must expire before cancellation'
            });
        }

        // Retrieve successful Stripe deposit payments
        const [deposits] = await connection.query(`
            SELECT
                Payment_id,
                Stripe_payment_id,
                Amount,
                Currency
            FROM PAYMENT
            WHERE Appointment_id = ?
                AND Payment_type = 'deposit'
                AND Status = 'succeeded'
                AND Payment_method = 'card'
                AND LEFT(Stripe_payment_id, 3) = 'pi_'
            FOR UPDATE
        `, [id]);

        // A StyleSlot appointment should have one Stripe deposit
        if (deposits.length > 1) {
            throw new Error(
                'Multiple deposits require manual review'
            );
        }

        const deposit = deposits[0];

        // Apply the 24-hour refund policy
        if (deposit && appointment.refund_eligible) {

            // Persist refund request before contacting Stripe
            const [refundRecord] = await connection.query(`
                INSERT INTO PAYMENT (
                    Appointment_id,
                    Stripe_payment_id,
                    Payment_type,
                    Amount,
                    Currency,
                    Status,
                    Paid_at,
                    Payment_method,
                    Stripe_checkout_session_id,
                    Refund_of_payment_id
                )
                VALUES (
                    ?, NULL, 'refund', ?, ?,
                    'pending', NULL, 'card', NULL, ?
                )
            `, [
                id,
                deposit.Amount,
                deposit.Currency,
                deposit.Payment_id
            ]);

            refundJob = {
                refundRecordId: refundRecord.insertId,
                appointmentId: Number(id),
                paymentId: deposit.Payment_id,
                paymentIntentId: deposit.Stripe_payment_id,
                refundAmount: Number(deposit.Amount),
                currency: deposit.Currency
            };
        }

        // Cancel the appointment and release the slot
        await connection.query(`
            UPDATE APPOINTMENT
            SET
                Status = 'cancelled',
                Reservation_expires_at = NULL
            WHERE Appointment_id = ?
                AND Client_id = ?
        `, [
            id,
            req.user.User_id
        ]);

        await connection.commit();

    } catch (error) {

        if (connection) {
            await connection.rollback();
        }

        console.error(
            'Cancellation error:',
            error.message
        );

        return res.status(500).json({
            success: false,
            message: 'Failed to cancel appointment'
        });

    } finally {

        if (connection) {
            connection.release();
        }
    }

    // No eligible Stripe deposit refund
    if (!refundJob) {

        return res.json({
            success: true,
            message: 'Appointment cancelled successfully',
            refund_amount: 0,
            refund_status: 'not_applicable'
        });
    }

    // Process the recorded refund through Stripe
    try {

        const refund = await createDepositRefund({
            appointmentId: refundJob.appointmentId,
            paymentId: refundJob.paymentId,
            paymentIntentId: refundJob.paymentIntentId,
            refundAmount: refundJob.refundAmount
        });

        // Verify Stripe's response
        if (
            refund.payment_intent !== refundJob.paymentIntentId ||
            refund.amount !== refundJob.refundAmount ||
            refund.currency !== refundJob.currency ||
            typeof refund.refund_id !== 'string' ||
            !refund.refund_id.startsWith('re_')
        ) {
            throw new Error(
                'Refund verification failed'
            );
        }

        let refundStatus = 'pending';

        if (refund.status === 'succeeded') {

            refundStatus = 'succeeded';

        } else if (
            ['failed', 'canceled'].includes(refund.status)
        ) {

            refundStatus = 'failed';
        }

        await db.query(`
            UPDATE PAYMENT
            SET
                Stripe_payment_id = ?,
                Status = ?,
                Paid_at = CASE
                    WHEN ? = 'succeeded' THEN NOW()
                    ELSE NULL
                END
            WHERE Payment_id = ?
                AND Payment_type = 'refund'
                AND Status = 'pending'
        `, [
            refund.refund_id,
            refundStatus,
            refundStatus,
            refundJob.refundRecordId
        ]);

        let message;

        if (refundStatus === 'succeeded') {

            message =
                'Appointment cancelled and deposit refunded successfully';

        } else if (refundStatus === 'failed') {

            message =
                'Appointment cancelled, but the refund requires review';

        } else {

            message =
                'Appointment cancelled. Your refund is being processed';
        }

        return res.json({
            success: true,
            message,
            refund_amount: refund.amount,
            refund_status: refundStatus
        });

    } catch (error) {

        console.error(
            'Stripe refund processing error:',
            error.message
        );

        // Keep persistent refund record for reconciliation
        return res.json({
            success: true,
            message:
                'Appointment cancelled. Refund awaiting verification',
            refund_amount: refundJob.refundAmount,
            refund_status: 'pending'
        });
    }
});

module.exports = router;