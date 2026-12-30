# Timeconsortium

The Astro site includes the public Timeless Consortium website and the private staff portal.

- [Staff portal architecture](docs/staff-portal-architecture.md) — the canonical five-department route map, shared data contracts and compatibility rules.
- [HQ implementation checklist](docs/hq-reconciliation.md) — verified behavior, known gaps, and Preview setup.
- [Ticketing runbook](TICKETING.md) — checkout, staff operations, integrations, and environment setup for Reverie & Ember.
- [Cursor project rule](.cursor/rules/staff-portal-architecture.mdc) — persistent guidance for staff portal changes.

## Verify locally

Use a checkout without a local `data/` directory or production environment credentials. The tests require Node.js and local PostgreSQL 17 tools (`PG_BIN` can point at their directory).

1. `npm ci`, `npm run check`, `npm run build`, and `npm test`.
2. `npm run test:e2e` for checkout, Square and email stand-ins, and staff operations.
3. For an interactive fixture, start `npm run test:e2e -- --serve`. In another terminal run `HQ_BROWSER_CHANNEL=chrome HQ_SCREENSHOTS=/absolute/output/path npm run test:hq-browser`. Without Chrome, install Playwright Chromium and omit `HQ_BROWSER_CHANNEL`. The browser test only accepts the loopback fixture.

The local test fixture and protected Vercel Preview do not authorize actions on the production database, ticket sales, payments, marketing providers, or event approvals.