const db = require('../db/connection');
const { verifyWebhook } = require('../stripe');

async function stripeWebhook(req, res) {
    let event;

    // Verify that the event genuinely came from Stripe
    try {
        event = verifyWebhook(
            req.body,
            req.headers['stripe-signature']
        );
    } catch (error) {
        console.error('Invalid Stripe webhook signature');
        return res.status(400).send('Invalid signature');
    }

    const session = event.data.object;

    // Ignore unrelated events and live-mode payments
    if (
        event.livemode ||
        session.metadata?.application !== 'StyleSlot' ||
        ![
            'checkout.session.completed',
            'checkout.session.expired'
        ].includes(event.type)
    ) {
        return res.json({ received: true });
    }

    let connection;

    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        // Retrieve and lock the matching payment
        const [rows] = await connection.query(`
            SELECT
                p.Payment_id,
                p.Appointment_id,
                p.Amount,
                p.Currency,
                p.Status AS payment_status,
                a.Status AS appointment_status
            FROM PAYMENT p
            JOIN APPOINTMENT a
                ON p.Appointment_id = a.Appointment_id
            WHERE p.Stripe_checkout_session_id = ?
                AND p.Payment_method = 'card'
            FOR UPDATE
        `, [session.id]);

        if (!rows.length) {
            throw new Error('Matching payment not found');
        }

        const payment = rows[0];

        // Prevent duplicate processing
        if (payment.payment_status === 'pending') {

            if (event.type === 'checkout.session.completed') {

                // Validate payment details
                if (
                    session.payment_status !== 'paid' ||
                    typeof session.payment_intent !== 'string' ||
                    session.currency !== payment.Currency.toLowerCase() ||
                    session.amount_total !==
                        Math.round(Number(payment.Amount) * 100) ||
                    String(payment.Appointment_id) !==
                        session.metadata.appointment_id
                ) {
                    throw new Error('Payment verification failed');
                }

                await connection.query(`
                    UPDATE PAYMENT
                    SET Status = 'succeeded',
                        Stripe_payment_id = ?,
                        Paid_at = NOW()
                    WHERE Payment_id = ?
                `, [
                    session.payment_intent,
                    payment.Payment_id
                ]);

                // Confirm only an active requested appointment
                const [result] = await connection.query(`
                    UPDATE APPOINTMENT
                    SET Status = 'confirmed'
                    WHERE Appointment_id = ?
                        AND Status = 'requested'
                `, [payment.Appointment_id]);

                if (!result.affectedRows) {
                    console.error(
                        'Paid appointment requires manual review:',
                        payment.Appointment_id
                    );
                }

            } else if (event.type === 'checkout.session.expired') {

                await connection.query(`
                    UPDATE PAYMENT
                    SET Status = 'failed'
                    WHERE Payment_id = ?
                `, [payment.Payment_id]);

                await connection.query(`
                    UPDATE APPOINTMENT
                    SET Status = 'cancelled'
                    WHERE Appointment_id = ?
                        AND Status = 'requested'
                `, [payment.Appointment_id]);
            }
        }

        await connection.commit();

        console.log('Stripe event processed:', event.type);

        return res.json({ received: true });

    } catch (error) {
        if (connection) {
            await connection.rollback().catch(() => {});
        }

        console.error('Stripe webhook error:', error.message);

        return res.status(500).json({
            success: false,
            message: 'Payment processing failed'
        });

    } finally {
        if (connection) connection.release();
    }
}

module.exports = { stripeWebhook };
