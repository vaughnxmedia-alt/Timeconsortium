# Reverie & Ember ticketing

Online checkout lives at `/tickets`. Staff manage sales at `/staff/tickets` and scan guests in at `/staff/tickets/check-in`. On a phone, Start camera asks for camera permission. On a laptop, Start camera asks for a phone number and creates a short-lived scanner link at `/staff/tickets/check-in/scan`. Automatic texting uses Twilio when `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` are set; otherwise the desk shows the link and a Messages compose action. A successful scan turns the result green and marks the guest checked in.

The [staff portal architecture](docs/staff-portal-architecture.md) places both routes in Ticketing & Audience Management alongside pricing, orders, attendees, the customer directory, waitlists, and segments. The proposed Settings department will own event configuration and approvals. Until those screens are implemented, use the existing `/staff/tickets` workflow below. Future audience and marketing views link to the same customer and consent records; they do not own separate contact lists or ticket ledgers.

Prices are in `src/lib/ticketing/catalog.mjs` and in the migration. Buyers pay exactly the listed price. General Admission and VIP each move to the next release only after every ticket in the current release is paid for.

## Environments

Only the Vercel Production deployment uses live inventory. Every other deployment uses separate sandbox inventory, sandbox Square credentials, and tickets marked TEST. Sandbox email goes only to `TICKETS_TEST_INBOX`.

## Database

Apply the ticketing migrations in order: `20261230160000_ticketing_engine.sql`, `20261230180000_event_policies.sql`, and `20261230190000_funnel_preview.sql`, under `supabase/migrations/`. The third migration also enabled the temporary production funnel preview described below; account for this when setting up a new production environment.

## Preview (sandbox)

Set these for the Vercel Preview environment, then redeploy:

- `SUPABASE_URL`, `SUPABASE_SECRET_KEY`
- `SQUARE_ENVIRONMENT=sandbox`, `SQUARE_APPLICATION_ID`, `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`
- `RESEND_API_KEY`, `RESEND_FROM_WELCOME`, `RESEND_FROM_OFFICE`, `TICKETS_TEST_INBOX`

Sandbox checkout confirms payments directly with Square, so a webhook is optional there. To test webhooks, Square must be able to reach `/api/square-webhook` on the preview.

## Production

1. Set `SQUARE_ENVIRONMENT=production`, `SQUARE_APPLICATION_ID`, `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`, the Supabase and Resend values, `CRON_SECRET`, and `TICKETS_SALES_APPROVED=true`.
2. Subscribe a Square webhook at `https://www.timelessconsortium.com/api/square-webhook` to `payment.created`, `payment.updated`, `refund.created`, and `refund.updated`. Set `SQUARE_WEBHOOK_SIGNATURE_KEY` and `SQUARE_WEBHOOK_NOTIFICATION_URL`.
3. In `/staff/tickets`, the owner reviews the saved venue capacity, ticket terms, refund policy, and tax treatment, sends a test email, confirms each requirement, and approves sales. Saving a draft does not mark those requirements confirmed.

Sales open at January 1, 2027, 12:00 AM CST only when every required check passes. Otherwise the signup form stays in place.

A temporary production funnel preview is on so the purchase buttons and checkout can be checked before launch. It is not the isolated Vercel Preview sandbox. Set `FUNNEL_PREVIEW` to false in `src/lib/ticketing/catalog.mjs` and set `funnel_preview` to false on the production settings row to restore the launch timer and normal sales gates.

## Behavior notes

- Reservations last 10 minutes. A payment with an unknown outcome keeps its seats until Square answers.
- A refund returns seats to the release currently on sale, so an earlier price never returns.
- Complimentary and sponsor tickets are limited to venue capacity minus the 200 paid tickets.
- Automatic reminders go out March 13 and March 19, 2027 when arrival instructions and `CRON_SECRET` are set.

## Tests

- `npm test` runs pricing and database tests against a throwaway local Postgres (set `PG_BIN` if it is not found).
- `npm run test:e2e` runs the full flow with stand-in Square and Resend servers. Add `-- --serve` to try it in a browser.
- `node --env-file=.env scripts/square-sandbox-check.mjs` runs real Square sandbox payments and refunds.
