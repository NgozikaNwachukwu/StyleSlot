const Stripe = require('stripe');

const secretKey = process.env.STRIPE_SECRET_KEY;

if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY is missing from .env');
}

if (!secretKey.startsWith('sk_test_')) {
    throw new Error('StyleSlot requires a Stripe test secret key');
}

const stripe = new Stripe(secretKey);

module.exports = stripe;