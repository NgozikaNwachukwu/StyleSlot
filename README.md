# StyleSlot
dbms project

## Stripe Payment Integration

StyleSlot supports Stripe Checkout in sandbox mode for online
appointment deposit payments, alongside the existing pay-at-salon option.

### Features

- Secure hosted Stripe Checkout.
- Deposit amounts retrieved directly from MySQL.
- Server-side webhook signature verification.
- Automatic appointment confirmation after successful payment.
- Declined payment handling.
- Automatic cancellation of expired unpaid reservations.
- Transaction-based database updates.
- Protection against duplicate payment processing.
- Customer dashboard payment status updates.

### Environment Configuration

Copy the example environment file:

```bash
cp .env.example .env
```

Configure the database credentials, session secret and following
Stripe environment variables:

```env
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
APP_URL=http://localhost:3000
```

Use Stripe sandbox credentials only. Never commit the .env file.

### Database Migration

Back up the existing database before applying migrations.

Ensure the previous Phase III migration and
db/migrations/001_booking_payment.sql have been applied.

Then execute:

db/migrations/003_stripe.sql
db/migrations/004_stripe_refunds.sql

Apply each required migration only once.

The Stripe migration extends payment identifier storage and adds
a unique Stripe Checkout Session identifier.

### Running the Application

Install dependencies:

```bash
npm install
```

Install and authorize Stripe CLI separately using the same sandbox
account as the configured Stripe secret key.

Start the Stripe webhook listener:

```bash
stripe listen --events checkout.session.completed,checkout.session.expired,refund.created,refund.updated,refund.failed --forward-to localhost:3000/api/stripe/webhook
```

Copy the webhook signing secret into STRIPE_WEBHOOK_SECRET
in the local .env file.

In a separate terminal, start the application:

```bash
npm start
```

Open http://localhost:3000 in your browser.

### Payment Workflow

1. Customer selects a stylist, service, date and time.
2. The backend validates availability and calculates the deposit.
3. An appointment is created with requested status.
4. The customer is redirected to Stripe Checkout.
5. Stripe processes the sandbox payment.
6. The backend verifies the signed webhook.
7. The payment is recorded and the appointment is confirmed.
8. The customer returns to their dashboard.

Unpaid Checkout Sessions expire after 35 minutes. The expiration
webhook cancels the reservation and marks the payment as failed.

### Testing

Successful test card: 4242 4242 4242 4242
Declined test card: 4000 0000 0000 0002

Use a future expiration date and any three-digit CVC.

| Test Case | Result |
|---|---|
| Stripe API connection | Passed |
| Checkout Session creation | Passed |
| Deposit calculation | Passed |
| Successful sandbox payment | Passed |
| Invalid webhook signature rejection | Passed |
| Automatic appointment confirmation | Passed |
| MySQL payment record verification | Passed |
| Declined payment handling | Passed |
| Checkout expiration | Passed |
| Automatic appointment cancellation | Passed |
| Customer dashboard redirection | Passed |

### Limitations

The integration is designed for sandbox testing.
Live payment processing, automatic refunds and production
deployment have not been implemented or validated.

