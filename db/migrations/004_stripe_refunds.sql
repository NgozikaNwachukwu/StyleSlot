ALTER TABLE PAYMENT
ADD COLUMN Refund_of_payment_id INT NULL,
ADD CONSTRAINT fk_refund_original_payment
    FOREIGN KEY (Refund_of_payment_id)
    REFERENCES PAYMENT(Payment_id),
ADD CONSTRAINT uq_refund_original_payment
    UNIQUE (Refund_of_payment_id);
