-- StyleSlot Stripe Payment Integration Migration
-- Back up the database before executing.
-- Run this migration only once.

USE styleslot;

ALTER TABLE PAYMENT
    MODIFY COLUMN Stripe_payment_id VARCHAR(255) NULL,
    ADD COLUMN Stripe_checkout_session_id VARCHAR(255) NULL,
    ADD CONSTRAINT uq_stripe_checkout_session
        UNIQUE (Stripe_checkout_session_id);

ALTER TABLE APPOINTMENT
    ADD COLUMN Reservation_expires_at DATETIME NULL;

SHOW CREATE TABLE PAYMENT;

SHOW CREATE TABLE APPOINTMENT;
