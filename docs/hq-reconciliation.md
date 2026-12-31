# Timeless Consortium HQ implementation checklist

This checklist is the evidence record for the five-department architecture. A route, schema, or configuration field alone does not count as a working feature. Tests referenced here use local fixtures and do not certify a production service or a configured Preview account.

## Baseline audit

The prior sidebar exposed Overview, Events, and Team; Analytics reported operational counts from legacy signups and orders. No traffic collector, attributed purchases, or historical traffic data existed. The linked Supabase project had staff members/sessions, events, legacy orders and launch notifications, intake records, and the Square ticketing engine, including separate engine orders, passes, refunds, and audit records. It did not have visitor analytics, canonical audience associations, or marketing campaign workflow tables.

The existing Square ticketing engine, mail delivery, staff sign-in, vendor and partner desks, public metadata, and sitemap are real systems and remain in use. A transactional email account is not proof of permission to send promotions. A configured search provider does not prove access to a property. A registered event does not automatically have its own checkout or historical data.

## Navigation and design

- **IMPLEMENTED AND TESTED** — Five persistent, collapsible departments use `HqShell`; Events and Team are secondary. The shared navigation contract validates registry slugs and prevents unsupported deep links from becoming redirects outside HQ (`tests/hq-governance.test.mjs`).
- **PARTIALLY IMPLEMENTED** — Reporting carries event and date selections and excludes unrelated event data. Per-event staff grants and future events' dedicated ticketing engines are not implemented. Global search finds pages and events; it does not search private contact or order records.
- **PARTIALLY IMPLEMENTED** — Shared responsive shell, branded metric/empty-state and table patterns, and explicit integration states are in use. These do not replace individualized usability or accessibility testing.

## Business Intelligence

- **PARTIALLY IMPLEMENTED** — Executive Overview reads the ticketing ledger, recorded orders, waitlist, visitor summary, operational exceptions, and the administrative audit feed. Included tax, fees, refunds and recorded net are distinct. Missing settlement details and legacy financial records can make net incomplete; no settlement-grade accounting is claimed.
- **IMPLEMENTED AND TESTED** — Consented first-party page views and active engagement, visit sessions, normalized acquisition, search and AI referral classification, and aggregate Vercel geography. No raw IP address or private page URLs are stored. PostgreSQL tests verify attribution, lane isolation, idempotent activity, date comparisons, and suppression of small location cohorts.
- **IMPLEMENTED AND TESTED** — Scoped visitor, page, geographic, acquisition and historical routes consume the same aggregate service and use full Chicago calendar dates, equal period comparisons and a spreadsheet-safe aggregate export.
- **PARTIALLY IMPLEMENTED** — Funnel reporting separates consented reach, reservations, waitlist signups and confirmed purchases; a campaign or geography cannot be credited with a purchase. Unavailable data is labeled, never imputed from traffic totals. See [visitor intelligence](visitor-intelligence.md) for definitions and retention.
- **NEEDS CONFIGURATION** — Protected Preview needs an isolated database and `VISITOR_ANALYTICS_ENABLED=1`; it has no historical backfill. Live traffic collection is not enabled.

## Ticketing & Audience Management

- **IMPLEMENTED AND TESTED** — Preserved paid inventory (150 GA + 50 VIP) and the approved release prices, totaling $12,725 at full price-tier sell-through. Ticketing tests cover launch, capacity, finite inventory, releases, concurrent reservations, matching payment, refund and check-in safety. Pricing and checkout activation are unchanged.
- **PARTIALLY IMPLEMENTED** — Pricing and Inventory, Orders and Payments, Guest Directory, Check-In, and Refunds reuse the existing event engine. Legacy/manual order workflows remain. Future events cannot use Reverie & Ember inventory; future-event sales and settlement reconciliation need separate work.
- **PARTIALLY IMPLEMENTED** — Customer Directory and Waitlist group evidence-linked records and preserve ambiguous records, with contact search, filters, source provenance and authorized CSV. Verified identities are not inferred from a name or claimed email. Legacy list membership is independent of marketing permissions. See [audience service](hq-audience-service.md).
- **PARTIALLY IMPLEMENTED** — Shared audience segments and consent/suppression rules support email eligibility. Review the audience service documentation for supported segment definitions and the remaining verified opt-in and reconciliation workflow.

## Marketing & Communications

- **PARTIALLY IMPLEMENTED** — Protected draft, template, audience selection, scheduling, suppression, unsubscribe, and delivery/reporting workflows depend on the shared audience service. There is no separate duplicate contact database. Live provider and scheduled dispatch are not enabled for this rollout.
- **NEEDS CONFIGURATION** — Resend marketing provider, verified sender/domain, delivery webhook, explicit staff mailbox proof for tests, and an authorized scheduler. Promotional consent is rechecked at send time. Transactional mail is separate. No messages were sent during development.
- **PARTIALLY IMPLEMENTED** — Automation configurations are available; only automation triggers with a verified runner and consent path can be considered operational. SMS is disabled pending a supported provider, permission, and verification.

## SEO & Search Intelligence

- **IMPLEMENTED AND TESTED** — Reusable metadata, canonical and JSON-LD infrastructure and public sitemap/crawler rules. Event offers are derived from authoritative public sales state; private and Preview pages are not indexed. Launch, payment, and capacity controls remain authoritative.
- **PARTIALLY IMPLEMENTED** — Page SEO, structured data, sitemaps, redirects, crawler policy, and technical audits show actual configuration or supported provider results. Not all authoring, scheduling, history, and remediation workflows are available from the UI.
- **NEEDS CONFIGURATION** — Verified Search Console/property credentials, Bing site credentials, and performance measurement integrations. Missing credentials and missing data are distinct from reported zeroes; see [search intelligence](search-intelligence.md).
- **PARTIALLY IMPLEMENTED** — AEO/GEO coverage, performance and AI referrals provide evidence and diagnostics; rankings or citations are not inferred from referral traffic. No comprehensive external AI citation tracking or unattended optimization is claimed.

## Settings, Security & Privacy

- **IMPLEMENTED AND TESTED** — Environment-scoped, owner-only privacy request and retention workflow. Status transitions reject stale state; mutations and append-only audit entries commit together. SQL tests verify cross-environment and public-role denial. Operational staff, legacy login, event registry and event approvals remain authoritative.
- **PARTIALLY IMPLEMENTED** — The audit view includes supported HQ and ticketing activity, not every sensitive action. Retention schedules are recorded but are not an execution log; privacy requests require staff to carry out any approved action independently. Custom roles, per-event assignments and unified public privacy-request intake are not available.
- **IMPLEMENTED AND TESTED** — Website consent panel provides Accept All, Reject Nonessential, and Customize Preferences. Optional analytics stays off until Accept All. The measurement API requires that consent cookie and excludes Global Privacy Control requests. Cookie preference is separate from permission to market to a contact.
- **NEEDS CONFIGURATION** — Isolated hosted Supabase for Preview, owner bootstrap using an authorized test identity, and provider credentials appropriate to that environment. No live staff passwords or sessions are copied.

## Rollout and verification

Production's migration history has different versions for some existing migration contents. Validate against a dedicated sandbox project; do not reconcile, reset, or push migrations against the linked live project as part of Preview setup. This feature branch does not authorize promotion, charges, refunds, marketing sends, or event/venue approvals.

Use the local verification commands in the repository README. For Preview, use a Vercel deployment protected by the owning team's authentication and provide an isolated Supabase project through `HQ_PREVIEW_SUPABASE_URL` and `HQ_PREVIEW_SUPABASE_SECRET_KEY` or `HQ_PREVIEW_SUPABASE_SERVICE_ROLE_KEY`. Inherited Preview keys do not authorize a connection to the production project.
