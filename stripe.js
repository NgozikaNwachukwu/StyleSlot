const Stripe = require('stripe');

function getStripe() {
    const key = process.env.STRIPE_SECRET_KEY;

    if (!key || !key.startsWith('sk_test_')) {
        throw new Error('A Stripe test secret key is required');
    }

    return Stripe(key);
}

async function createCheckoutSession({
    appointmentId,
    bookingReference,
    amountCents
}) {
    const stripe = getStripe();
    const appUrl = process.env.APP_URL || 'http://localhost:3000';

    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        throw new Error('Invalid payment amount');
    }

    return stripe.checkout.sessions.create({
        allowed_payment_method_types: ['card'],
        mode: 'payment',

        line_items: [{
            price_data: {
                currency: 'cad',
                product_data: {
                    name: 'StyleSlot Appointment Deposit'
                },
                unit_amount: amountCents
            },
            quantity: 1
        }],

        metadata: {
            application: 'StyleSlot',
            appointment_id: String(appointmentId),
            booking_reference: bookingReference
        },

        success_url: `${appUrl}/dashboard.html?checkout=success`,
        cancel_url: `${appUrl}/dashboard.html?checkout=cancelled`,

        expires_at: Math.floor(Date.now() / 1000) + 2100

    }, {
        idempotencyKey: bookingReference
    });
}

function verifyWebhook(payload, signature) {
    const stripe = getStripe();

    return stripe.webhooks.constructEvent(
        payload,
        signature,
        process.env.STRIPE_WEBHOOK_SECRET
    );
}

module.exports = {
    getStripe,
    createCheckoutSession,
    verifyWebhook
};
