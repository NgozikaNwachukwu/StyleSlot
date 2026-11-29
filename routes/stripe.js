const express = require('express');
const stripe = require('../config/stripe');
const db = require('../db/connection');

const router = express.Router();

router.post(
    '/webhook',
    express.raw({ type: 'application/json' }),
    async (req, res) => {

        const signature = req.headers['stripe-signature'];

        let event;

        // Verify that the request came from Stripe
        try {
            event = stripe.webhooks.constructEvent(
                req.body,
                signature,
                process.env.STRIPE_WEBHOOK_SECRET
            );
        } catch (error) {

            console.error(
                'Webhook verification failed:',
                error.message
            );

            return res.status(400).send(
                'Invalid webhook signature'
            );
        }

        const supportedEvents = [
            'checkout.session.completed',
            'checkout.session.expired',
            'refund.created',
            'refund.updated',
            'refund.failed'
        ];

        if (!supportedEvents.includes(event.type)) {
            return res.json({ received: true });
        }

        // Only accept Stripe test-mode events
        if (event.livemode) {
            return res.status(400).json({
                success: false,
                message: 'Live mode is not supported'
            });
        }

        let connection;

        try {

            // ==========================================
            // STRIPE REFUND WEBHOOKS
            // ==========================================

            if (event.type.startsWith('refund.')) {

                const eventRefund = event.data.object;

                // Retrieve the latest refund state from Stripe
                const refund = await stripe.refunds.retrieve(
                    eventRefund.id
                );

                const appointmentId = Number(
                    refund.metadata?.appointment_id
                );

                const originalPaymentId = Number(
                    refund.metadata?.payment_id
                );

                // Ignore refunds unrelated to StyleSlot
                if (
                    !Number.isSafeInteger(appointmentId) ||
                    appointmentId <= 0 ||
                    !Number.isSafeInteger(originalPaymentId) ||
                    originalPaymentId <= 0
                ) {
                    return res.json({ received: true });
                }

                connection = await db.getConnection();

                await connection.beginTransaction();

                // Lock the appointment first
                const [appointments] = await connection.query(
                    `SELECT
                        Appointment_id,
                        Status
                     FROM APPOINTMENT
                     WHERE Appointment_id = ?
                     FOR UPDATE`,
                    [appointmentId]
                );

                if (!appointments.length) {
                    throw new Error('Refund appointment not found');
                }

                // Find the original deposit
                const [deposits] = await connection.query(
                    `SELECT
                        Payment_id,
                        Stripe_payment_id,
                        Amount,
                        Currency,
                        Status,
                        Payment_method
                     FROM PAYMENT
                     WHERE Payment_id = ?
                       AND Appointment_id = ?
                       AND Payment_type = 'deposit'
                     FOR UPDATE`,
                    [
                        originalPaymentId,
                        appointmentId
                    ]
                );

                if (!deposits.length) {
                    throw new Error('Original deposit not found');
                }

                const deposit = deposits[0];

                // Verify the original Stripe payment
                if (
                    deposit.Status !== 'succeeded' ||
                    deposit.Payment_method !== 'card' ||
                    refund.payment_intent !==
                        deposit.Stripe_payment_id ||
                    refund.currency.toUpperCase() !==
                        deposit.Currency.toUpperCase()
                ) {
                    throw new Error(
                        'Original payment verification failed'
                    );
                }

                // Find the existing refund record
                const [refundRecords] = await connection.query(
                    `SELECT
                        Payment_id,
                        Stripe_payment_id,
                        Amount,
                        Currency,
                        Status
                     FROM PAYMENT
                     WHERE Appointment_id = ?
                       AND Refund_of_payment_id = ?
                       AND Payment_type = 'refund'
                     FOR UPDATE`,
                    [
                        appointmentId,
                        originalPaymentId
                    ]
                );

                if (!refundRecords.length) {
                    throw new Error(
                        'Matching refund record not found'
                    );
                }

                const refundRecord = refundRecords[0];

                // Verify refund amount and currency
                if (
                    refund.amount !==
                        Math.round(
                            Number(refundRecord.Amount) * 100
                        ) ||
                    refund.amount !==
                        Math.round(
                            Number(deposit.Amount) * 100
                        ) ||
                    refund.currency.toUpperCase() !==
                        refundRecord.Currency.toUpperCase() ||
                    appointments[0].Status !== 'cancelled'
                ) {
                    throw new Error(
                        'Refund verification failed'
                    );
                }

                // Prevent linking a different Stripe refund
                if (
                    refundRecord.Stripe_payment_id &&
                    refundRecord.Stripe_payment_id !== refund.id
                ) {
                    throw new Error(
                        'Refund reference mismatch'
                    );
                }

                // Convert Stripe status to database status
                let refundStatus = 'pending';

                if (refund.status === 'succeeded') {

                    refundStatus = 'succeeded';

                } else if (
                    ['failed', 'canceled'].includes(
                        refund.status
                    )
                ) {

                    refundStatus = 'failed';
                }

                // Avoid overwriting a final status with
                // an older pending webhook
                if (
                    ['succeeded', 'failed'].includes(
                        refundRecord.Status
                    ) &&
                    refundStatus === 'pending'
                ) {

                    await connection.commit();

                    return res.json({
                        received: true
                    });
                }

                // Update the existing refund record
                await connection.query(
                    `UPDATE PAYMENT
                     SET
                        Stripe_payment_id = ?,
                        Status = ?,
                        Paid_at = CASE
                            WHEN ? = 'succeeded'
                            THEN COALESCE(Paid_at, NOW())
                            ELSE NULL
                        END
                     WHERE Payment_id = ?
                       AND Payment_type = 'refund'`,
                    [
                        refund.id,
                        refundStatus,
                        refundStatus,
                        refundRecord.Payment_id
                    ]
                );

                await connection.commit();

                console.log(
                    'Refund processed:',
                    {
                        appointment_id: appointmentId,
                        payment_id: refundRecord.Payment_id,
                        refund_id: refund.id,
                        amount: refund.amount / 100,
                        status: refundStatus
                    }
                );

                return res.json({
                    received: true
                });
            }

            // ==========================================
            // STRIPE CHECKOUT WEBHOOKS
            // ==========================================

            const session = event.data.object;

            const appointmentId = Number(
                session.metadata?.appointment_id
            );

            // Ignore standalone test sessions
            if (
                !Number.isSafeInteger(appointmentId) ||
                appointmentId <= 0
            ) {
                return res.json({
                    received: true
                });
            }

            connection = await db.getConnection();

            await connection.beginTransaction();

            const [rows] = await connection.query(
                `SELECT
                    a.Appointment_id,
                    a.Client_id,
                    a.Status AS Appointment_status,
                    p.Payment_id,
                    p.Status AS Payment_status,
                    p.Amount,
                    p.Currency
                 FROM APPOINTMENT a
                 JOIN PAYMENT p
                    ON p.Appointment_id = a.Appointment_id
                 WHERE a.Appointment_id = ?
                   AND p.Stripe_checkout_session_id = ?
                   AND p.Payment_type = 'deposit'
                 FOR UPDATE`,
                [
                    appointmentId,
                    session.id
                ]
            );

            if (rows.length === 0) {
                throw new Error(
                    'Matching payment not found'
                );
            }

            const payment = rows[0];

            // ==========================================
            // SUCCESSFUL DEPOSIT PAYMENT
            // ==========================================

            if (
                event.type === 'checkout.session.completed'
            ) {

                if (
                    session.payment_status !== 'paid' ||
                    session.amount_total !==
                        Math.round(
                            Number(payment.Amount) * 100
                        ) ||
                    session.currency.toUpperCase() !==
                        payment.Currency.toUpperCase() ||
                    String(payment.Client_id) !==
                        session.metadata.client_id ||
                    typeof session.payment_intent !== 'string'
                ) {
                    throw new Error(
                        'Payment verification failed'
                    );
                }

                // Prevent duplicate processing
                if (
                    payment.Payment_status !== 'succeeded'
                ) {

                    if (
                        payment.Appointment_status !==
                            'requested' ||
                        payment.Payment_status !==
                            'pending'
                    ) {
                        throw new Error(
                            'Unexpected appointment or payment status'
                        );
                    }

                    await connection.query(
                        `UPDATE PAYMENT
                         SET
                            Status = 'succeeded',
                            Stripe_payment_id = ?,
                            Paid_at = NOW()
                         WHERE Payment_id = ?`,
                        [
                            session.payment_intent,
                            payment.Payment_id
                        ]
                    );

                    await connection.query(
                        `UPDATE APPOINTMENT
                         SET
                            Status = 'confirmed',
                            Reservation_expires_at = NULL
                         WHERE Appointment_id = ?`,
                        [appointmentId]
                    );

                    console.log(
                        'Appointment confirmed:',
                        appointmentId
                    );
                }
            }

            // ==========================================
            // EXPIRED CHECKOUT SESSION
            // ==========================================

            if (
                event.type === 'checkout.session.expired'
            ) {

                if (
                    payment.Payment_status === 'pending' &&
                    payment.Appointment_status === 'requested'
                ) {

                    await connection.query(
                        `UPDATE PAYMENT
                         SET Status = 'failed'
                         WHERE Payment_id = ?`,
                        [payment.Payment_id]
                    );

                    await connection.query(
                        `UPDATE APPOINTMENT
                         SET
                            Status = 'cancelled',
                            Reservation_expires_at = NULL
                         WHERE Appointment_id = ?`,
                        [appointmentId]
                    );

                    console.log(
                        'Reservation expired:',
                        appointmentId
                    );
                }
            }

            await connection.commit();

            return res.json({
                received: true
            });

        } catch (error) {

            if (connection) {
                await connection.rollback();
            }

            console.error(
                'Stripe webhook error:',
                error.message
            );

            return res.status(500).json({
                success: false,
                message: 'Webhook processing failed'
            });

        } finally {

            if (connection) {
                connection.release();
            }
        }
    }
);

module.exports = router;