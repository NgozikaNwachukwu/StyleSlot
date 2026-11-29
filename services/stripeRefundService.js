const stripe = require('../config/stripe');

async function createDepositRefund({
    appointmentId,
    paymentId,
    paymentIntentId,
    refundAmount
}) {
    if (
        typeof paymentIntentId !== 'string' ||
        !paymentIntentId.startsWith('pi_')
    ) {
        throw new Error('Invalid Stripe payment intent');
    }

    const amountInCents = Math.round(
        Number(refundAmount) * 100
    );

    if (
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
    ) {
        throw new Error('Invalid refund amount');
    }

    if (
        !Number.isSafeInteger(Number(appointmentId)) ||
        Number(appointmentId) <= 0 ||
        !Number.isSafeInteger(Number(paymentId)) ||
        Number(paymentId) <= 0
    ) {
        throw new Error('Invalid appointment or payment ID');
    }

    const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
        amount: amountInCents,
        reason: 'requested_by_customer',
        metadata: {
            appointment_id: String(appointmentId),
            payment_id: String(paymentId)
        }
    }, {
        idempotencyKey: `deposit-refund-${paymentId}`
    });

    return {
        refund_id: refund.id,
        amount: refund.amount / 100,
        currency: refund.currency.toUpperCase(),
        status: refund.status,
        payment_intent: refund.payment_intent
    };
}

module.exports = {
    createDepositRefund
};
