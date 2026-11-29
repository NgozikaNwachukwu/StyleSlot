const stripe = require('../config/stripe');

async function createCheckoutSession({
    appointmentId,
    clientId,
    serviceName,
    depositAmount
}) {
    const amountInCents = Math.round(
        Number(depositAmount) * 100
    );

    if (!Number.isSafeInteger(amountInCents) ||
        amountInCents < 50) {
        throw new Error('Invalid deposit amount');
    }

    const baseUrl = process.env.APP_BASE_URL;

    if (!baseUrl) {
        throw new Error('APP_BASE_URL is missing');
    }

    const session = await stripe.checkout.sessions.create({
        mode: 'payment',

        allowed_payment_method_types: ['card'],

        line_items: [
            {
                price_data: {
                    currency: 'cad',
                    product_data: {
                        name: `StyleSlot Deposit - ${serviceName}`
                    },
                    unit_amount: amountInCents
                },
                quantity: 1
            }
        ],

        client_reference_id: String(appointmentId),

        metadata: {
            appointment_id: String(appointmentId),
            client_id: String(clientId)
        },

        success_url:
            `${baseUrl}/dashboard.html?payment=success&session_id={CHECKOUT_SESSION_ID}`,

        cancel_url:
            `${baseUrl}/dashboard.html?payment=cancelled`,

        expires_at:
            Math.floor(Date.now() / 1000) + 31 * 60

    }, {
        idempotencyKey: `appointment-deposit-${appointmentId}`
    });

    return session;
}

module.exports = {
    createCheckoutSession
};