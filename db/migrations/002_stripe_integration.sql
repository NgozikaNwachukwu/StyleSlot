-- StyleSlot Stripe Integration Migration

USE styleslot;

ALTER TABLE PAYMENT
    MODIFY COLUMN Stripe_payment_id VARCHAR(255) NOT NULL,
    ADD COLUMN Stripe_checkout_session_id VARCHAR(255) NULL,
    ADD CONSTRAINT uq_stripe_checkout_session
        UNIQUE (Stripe_checkout_session_id);
