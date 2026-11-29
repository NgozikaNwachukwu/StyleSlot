const stripe = require('../config/stripe');
const db = require('../db/connection');

let recoveryRunning = false;

// ==========================================
// CHECKOUT RECOVERY
// ==========================================

async function recoverPendingCheckouts() {

    const [jobs] = await db.query(`
        SELECT
            a.Appointment_id,
            a.Client_id,
            a.Reservation_expires_at,
            p.Payment_id,
            p.Stripe_checkout_session_id,
            p.Amount,
            p.Currency
        FROM APPOINTMENT a
        JOIN PAYMENT p
            ON p.Appointment_id = a.Appointment_id
        WHERE a.Status = 'requested'
            AND a.Reservation_expires_at IS NOT NULL
            AND p.Payment_type = 'deposit'
            AND p.Payment_method = 'card'
            AND p.Status = 'pending'
            AND p.Stripe_checkout_session_id IS NOT NULL
    `);

    for (const job of jobs) {

        let connection;
        let transactionStarted = false;

        try {

            // Retrieve actual checkout status from Stripe
            const session =
                await stripe.checkout.sessions.retrieve(
                    job.Stripe_checkout_session_id
                );

            // Verify checkout ownership and amount
            if (
                session.id !== job.Stripe_checkout_session_id ||
                session.livemode !== false ||
                session.mode !== 'payment' ||
                session.metadata?.appointment_id !==
                    String(job.Appointment_id) ||
                session.metadata?.client_id !==
                    String(job.Client_id) ||
                session.amount_total !==
                    Math.round(Number(job.Amount) * 100) ||
                session.currency?.toUpperCase() !==
                    job.Currency.toUpperCase()
            ) {
                throw new Error(
                    'Checkout recovery verification failed'
                );
            }

            const paid =
                session.status === 'complete' &&
                session.payment_status === 'paid';

            const expired =
                session.status === 'expired' &&
                session.payment_status === 'unpaid';

            // Leave active checkout sessions untouched
            if (!paid && !expired) {
                continue;
            }

            let paymentIntentId = null;

            if (paid) {

                paymentIntentId =
                    typeof session.payment_intent === 'string'
                        ? session.payment_intent
                        : session.payment_intent?.id;

                if (
                    !paymentIntentId ||
                    !paymentIntentId.startsWith('pi_')
                ) {
                    throw new Error(
                        'Missing Stripe payment intent'
                    );
                }
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            // Lock appointment before making changes
            const [appointments] = await connection.query(`
                SELECT
                    Appointment_id,
                    Client_id,
                    Status,
                    Reservation_expires_at
                FROM APPOINTMENT
                WHERE Appointment_id = ?
                FOR UPDATE
            `, [job.Appointment_id]);

            const appointment = appointments[0];

            // Webhook may have already processed this appointment
            if (
                !appointment ||
                appointment.Status !== 'requested' ||
                appointment.Reservation_expires_at === null ||
                String(appointment.Client_id) !==
                    String(job.Client_id)
            ) {

                await connection.rollback();
                transactionStarted = false;

                continue;
            }

            // Lock and verify pending payment
            const [payments] = await connection.query(`
                SELECT
                    Payment_id,
                    Appointment_id,
                    Stripe_checkout_session_id,
                    Amount,
                    Currency,
                    Status
                FROM PAYMENT
                WHERE Payment_id = ?
                    AND Payment_type = 'deposit'
                    AND Payment_method = 'card'
                FOR UPDATE
            `, [job.Payment_id]);

            const payment = payments[0];

            if (
                !payment ||
                payment.Status !== 'pending' ||
                String(payment.Appointment_id) !==
                    String(job.Appointment_id) ||
                payment.Stripe_checkout_session_id !== session.id ||
                Math.round(Number(payment.Amount) * 100) !==
                    session.amount_total ||
                payment.Currency.toUpperCase() !==
                    session.currency.toUpperCase()
            ) {

                await connection.rollback();
                transactionStarted = false;

                continue;
            }

            // ======================================
            // RECOVER SUCCESSFUL PAYMENT
            // ======================================

            if (paid) {

                await connection.query(`
                    UPDATE PAYMENT
                    SET
                        Stripe_payment_id = ?,
                        Status = 'succeeded',
                        Paid_at = NOW()
                    WHERE Payment_id = ?
                `, [
                    paymentIntentId,
                    job.Payment_id
                ]);

                await connection.query(`
                    UPDATE APPOINTMENT
                    SET
                        Status = 'confirmed',
                        Reservation_expires_at = NULL
                    WHERE Appointment_id = ?
                `, [job.Appointment_id]);

            }

            // ======================================
            // RECOVER EXPIRED CHECKOUT
            // ======================================

            if (expired) {

                await connection.query(`
                    UPDATE PAYMENT
                    SET
                        Status = 'failed',
                        Paid_at = NULL
                    WHERE Payment_id = ?
                `, [job.Payment_id]);

                await connection.query(`
                    UPDATE APPOINTMENT
                    SET
                        Status = 'cancelled',
                        Reservation_expires_at = NULL
                    WHERE Appointment_id = ?
                `, [job.Appointment_id]);
            }

            await connection.commit();
            transactionStarted = false;

            console.log(
                'Checkout recovered:',
                job.Appointment_id,
                paid ? 'confirmed' : 'cancelled'
            );

        } catch (error) {

            if (connection && transactionStarted) {

                await connection.rollback().catch(() => {});
            }

            console.error(
                'Checkout recovery error:',
                job.Appointment_id,
                error.message
            );

        } finally {

            if (connection) {
                connection.release();
            }
        }
    }
}

// ==========================================
// FIND EXISTING STRIPE REFUND
// ==========================================

async function findExistingRefund(job) {

    const refunds = stripe.refunds.list({
        payment_intent: job.Payment_intent_id,
        limit: 100
    });

    for await (const refund of refunds) {

        if (
            refund.metadata?.payment_id ===
                String(job.Original_payment_id) &&
            refund.metadata?.appointment_id ===
                String(job.Appointment_id)
        ) {
            return refund;
        }
    }

    return null;
}

// ==========================================
// REFUND RECOVERY
// ==========================================

async function recoverRefundRecords() {

    const [jobs] = await db.query(`
        SELECT
            r.Payment_id AS Refund_record_id,
            r.Appointment_id,
            r.Stripe_payment_id AS Refund_id,
            r.Amount,
            r.Currency,
            p.Payment_id AS Original_payment_id,
            p.Stripe_payment_id AS Payment_intent_id
        FROM PAYMENT r
        JOIN PAYMENT p
            ON p.Payment_id = r.Refund_of_payment_id
            AND p.Appointment_id = r.Appointment_id
        JOIN APPOINTMENT a
            ON a.Appointment_id = r.Appointment_id
        WHERE r.Payment_type = 'refund'
            AND r.Status = 'pending'
            AND r.Payment_method = 'card'
            AND p.Payment_type = 'deposit'
            AND p.Status = 'succeeded'
            AND p.Payment_method = 'card'
            AND a.Status = 'cancelled'
            AND LEFT(p.Stripe_payment_id, 3) = 'pi_'
    `);

    for (const job of jobs) {

        try {

            let refund;

            // Retrieve known refund
            if (job.Refund_id) {

                refund = await stripe.refunds.retrieve(
                    job.Refund_id
                );

            } else {

                refund = await findExistingRefund(job);
            }

            // Prevent accidental duplicate refunds
            if (!refund) {

                console.warn(
                    'Refund requires reconciliation:',
                    job.Refund_record_id
                );

                continue;
            }

            // Verify recovered refund
            if (
                refund.payment_intent !==
                    job.Payment_intent_id ||
                refund.amount !==
                    Math.round(Number(job.Amount) * 100) ||
                refund.currency.toUpperCase() !==
                    job.Currency.toUpperCase() ||
                refund.metadata?.payment_id !==
                    String(job.Original_payment_id) ||
                refund.metadata?.appointment_id !==
                    String(job.Appointment_id)
            ) {
                throw new Error(
                    'Recovered refund verification failed'
                );
            }

            let status = 'pending';

            if (refund.status === 'succeeded') {

                status = 'succeeded';

            } else if (
                ['failed', 'canceled'].includes(
                    refund.status
                )
            ) {

                status = 'failed';
            }

            await db.query(`
                UPDATE PAYMENT
                SET
                    Stripe_payment_id = ?,
                    Status = ?,
                    Paid_at = CASE
                        WHEN ? = 'succeeded'
                        THEN NOW()
                        ELSE NULL
                    END
                WHERE Payment_id = ?
                    AND Payment_type = 'refund'
                    AND Status = 'pending'
                    AND (
                        Stripe_payment_id IS NULL
                        OR Stripe_payment_id = ?
                    )
            `, [
                refund.id,
                status,
                status,
                job.Refund_record_id,
                refund.id
            ]);

            console.log(
                'Refund recovered:',
                job.Refund_record_id,
                status
            );

        } catch (error) {

            console.error(
                'Refund recovery error:',
                job.Refund_record_id,
                error.message
            );
        }
    }
}

// ==========================================
// MAIN STRIPE RECOVERY SERVICE
// ==========================================

async function recoverPendingRefunds() {

    // Prevent overlapping recovery executions
    if (recoveryRunning) {
        return;
    }

    recoveryRunning = true;

    try {

        // Recover missed checkout events
        try {

            await recoverPendingCheckouts();

        } catch (error) {

            console.error(
                'Checkout recovery service error:',
                error.message
            );
        }

        // Recover missed refund events
        try {

            await recoverRefundRecords();

        } catch (error) {

            console.error(
                'Refund recovery service error:',
                error.message
            );
        }

    } finally {

        recoveryRunning = false;
    }
}

module.exports = {
    recoverPendingRefunds
};