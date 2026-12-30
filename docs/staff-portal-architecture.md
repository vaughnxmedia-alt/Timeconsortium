# Timeless Consortium staff portal architecture

This is the canonical architecture. It supersedes earlier department and navigation proposals without retiring their functional, security, privacy, analytics, ticketing, or search requirements. The Astro staff portal uses `src/components/HqShell.astro` and `src/lib/hq/navigation.mjs` as its shared navigation. See the [implementation checklist](hq-reconciliation.md) for what is connected, tested, externally configured, or outstanding.

## 1. Business Intelligence

Combines Executive Overview, Visitor Intelligence, and Geographic Intelligence into one reporting department.

- `/staff` — Business Intelligence Overview: consolidated revenue, traffic, visitor behavior, geographic markets, audience growth, conversions, and campaign attribution. Link each summary to its detailed report. Retain the signed-out staff entry at this same URL.
- `/staff/analytics` — Visitor Intelligence: visits, consented browsers, engagement, and visitor behavior.
- `/staff/analytics/pages` — Page Performance: views, active engagement, and entry pages.
- `/staff/analytics/geography` — Geographic Intelligence: aggregate geographic markets, traffic, and conversion by region where available.
- `/staff/analytics/acquisition` — Traffic Acquisition: channels, sources, referrers, and campaign attribution.
- `/staff/analytics/conversions` — Conversion Intelligence: funnel steps from visits and signups to completed purchases; keep waitlist signups, reservations, and confirmed purchases distinct.
- `/staff/analytics/reports` — Historical Reports: shared time-series definitions, period comparisons, and permission-scoped exports.

Use one reporting service and metric dictionary across BI, Ticketing, and Marketing. Reconcile Square and legacy/manual orders without double-counting, and use confirmed payment and refund records for revenue. Report gross sales, included tax, processing fees, refunds, and net revenue distinctly, noting missing settlement data. Define time zone, attribution model, event coverage, and freshness; report gaps as unavailable, not zero. Keep individual identities out of aggregate geography reports and suppress small groups where they would expose individuals.

## 2. Ticketing & Audience Management

Combines ticketing, attendees, CRM, and waitlist operations.

- `/staff/tickets` — Ticketing Overview.
- `/staff/tickets/inventory` — Pricing and Inventory, including releases, holds, and capacity.
- `/staff/tickets/orders` — Orders and Payments, including refunds and reconciliation.
- `/staff/tickets/attendees` — Guest Directory: event roster and issued passes.
- `/staff/tickets/check-in` — Event Check-In: scan or manually validate passes.
- `/staff/tickets/refunds` — Refund history and payment exceptions.
- `/staff/audience` — Customer Directory: contact details and associated purchases, waitlists, marketing permissions, and attendance.
- `/staff/audience/waitlist` — Waitlist: distinguish launch notifications from sold-out, admission-specific waitlists.
- `/staff/audience/segments` — Audience Segments: reusable definitions and membership used by campaigns and automations.

Maintain one authoritative customer identity per person within an environment, with stable IDs and linked contact points. Use a shared identity service for ticket buyers, named guests, waitlist entries, and marketing contacts. Resolve verified, normalized contact points idempotently; keep ambiguous matches for review and never merge solely by name or by a buyer’s email on someone else’s ticket. Preserve immutable order snapshots, payment IDs, pass records, and consent history when linking customers. Backfill existing ticketing, legacy order, and notify-list records with reconciliation before migrating writes. Joining a waitlist, purchasing, or checking in does not confer marketing permission.

Keep the existing ticketing engine authoritative for inventory, payments, refunds, and attendance. Preserve all launch, advertised-price, tax, capacity, approval, hold, idempotency, webhook, and check-in controls described in [the ticketing runbook](../TICKETING.md). Event approval/configuration belongs in Settings; Ticketing shows its status and links to the same settings, without a second approval workflow.

## 3. Marketing & Communications

- `/staff/marketing` — Communications overview.
- `/staff/marketing/campaigns` — Campaign planning, scheduling, and delivery status.
- `/staff/marketing/email` — Email operations.
- `/staff/marketing/sms` — SMS operations.
- `/staff/marketing/automations` — Triggered communications and run history.
- `/staff/marketing/templates` — Reusable, versioned message templates.
- `/staff/marketing/reports` — Send, engagement, and campaign outcome reports using BI attribution definitions.

Consume Ticketing & Audience Management segment IDs and shared contact and consent records. Recheck channel permission, purpose, and suppression at send time, including queued jobs; maintain transactional communications separately from promotional mail/SMS. Keep campaign and delivery records, not a second customer database. Use the existing email delivery integration and route new SMS work through a configured provider; do not imply SMS is already enabled.

## 4. SEO & Search Intelligence

- `/staff/seo` — Search health and prioritized findings.
- `/staff/seo/search` — Search integrations, indexing, search reporting, and coverage.
- `/staff/seo/content` — On-page SEO, answer engine optimization (AEO), and generative engine optimization (GEO).
- `/staff/seo/keywords` — Keywords and search topics.
- `/staff/seo/structured-data` — Structured data inventory and validation.
- `/staff/seo/sitemaps`, `/staff/seo/indexing`, and `/staff/seo/redirects` — Discovery coverage and routes.
- `/staff/seo/crawlers` — Crawler policy and robots directives.
- `/staff/seo/audits` — Automated audits, scheduled runs, findings, and remediation history.
- `/staff/seo/performance` — Page performance and Core Web Vitals.
- `/staff/seo/ai-visibility` — AI discovery, mentions, and citations with source and measurement limitations.
- `/staff/seo/integrations` — Search provider configuration and supported verification.

Carry forward all previously specified SEO, AEO, GEO, structured data, search integration, crawler management, auditing, performance, and AI visibility requirements. Use the existing public metadata, canonicals, event markup, and sitemap as the starting point. Keep staff routes, private checkout/order URLs, and sandbox URLs out of public indexing and audits that target the public site. Search visibility belongs here; BI uses shared attribution definitions for downstream visits and conversions.

## 5. Settings, Security & Privacy

- `/staff/settings` — Organization and security configuration.
- `/staff/settings/events` — Event directory, event configuration, and approval controls.
- `/staff/settings/integrations` — Connection status and configuration for payment, communication, analytics, and search services.
- `/staff/settings/team` — Staff accounts, invitations, and membership.
- `/staff/settings/permissions` — Administrative permissions and event access.
- `/staff/privacy` — Privacy operations and policy overview.
- `/staff/privacy/consent` — Consent policies, history, and preferences.
- `/staff/privacy/retention` — Retention schedules and controlled deletion or anonymization.
- `/staff/audit` — Permission-scoped audit history for sensitive administrative actions.

Reuse existing staff sessions, password setup, invitations, role checks, and owner-only controls. Enforce authorization server-side on each page, action, export, and job; hiding a link is not an access check. Record the actor, event, environment, action, and timestamp for sensitive operations without logging secrets, card data, or unnecessary personal data. Apply retention rules to operational records and reporting data while respecting required financial retention.

## Shared portal contracts

- **Navigation and design:** `HqShell` owns the five primary items above, in that order. Use collapsible subsections, a distinct active page state, keyboard-accessible controls, and a consistent mobile pattern. `/staff/tickets` and `/staff/audience` belong to one primary item; `/staff/settings`, `/staff/privacy`, and `/staff/audit` belong to one primary item. Account and sign-out are shell utilities, not departments. Reuse shared headings, forms, tables, status messages, and empty/error/loading states.
- **Event and date context:** Use the existing event registry as the starting point for the global selector, including the built-in Reverie & Ember event and future events. Resolve event slugs to stable event IDs server-side and retain selection across applicable routes (for example `?event=reverie-and-ember&from=2027-03-01&to=2027-03-20`). Validate event access, range, and reporting time zone centrally. Allow all-event reports only where supported and authorized; require a concrete event for operational actions such as check-in. Do not silently show Reverie & Ember data on an unsupported future event or apply date filters to actions or settings.
- **Records and APIs:** Share one authoritative event registry, customer directory, ticketing ledger, consent history, and segment service. Use shared server-side queries and commands across pages, APIs, exports, and jobs. Provider integrations reconcile to those records; aggregate reporting views may be derived, but must not become independent writable systems. The current ticketing engine is event-specific; event filtering in the UI is not a substitute for event-scoped records, inventory locks, and reconciliation.
- **Environment isolation:** Resolve sandbox or production server-side, independently of event/date filters and staff input. Partition event records, customers, permissions, reporting, provider credentials and identifiers, messaging jobs, exports, and audit history by environment. Sandbox uses test destinations and test credentials and must never mutate live records or appear in live totals.

## Compatibility and rollout

- Preserve `/staff`, `/staff/analytics`, `/staff/tickets`, `/staff/tickets/check-in`, and `/staff/tickets/guests.csv`. Move existing analytics summaries to BI’s overview or detailed reports before replacing the content at `/staff/analytics`; retain the existing CSV URL, permissions, and consumer-facing format.
- Keep `/staff/subscribers` until the replacement Waitlist and Marketing Email/Reports cover both the signup list and its existing send/history workflow. Then route the old read URL to `/staff/audience/waitlist` with a clear link to the relocated communications tools. Keep existing API actions compatible during the transition.
- Move `/staff/events` and event detail management toward `/staff/settings/events`; preserve event-scoped links under `/staff/events/[slug]` and `/staff/events/[slug]/[section]` until their corresponding screens support that actual event. Preserve vendor and partner management at `/staff/vendors`, `/staff/vendors/[id]`, and `/staff/partners`, with access through contextual event operations rather than a sixth primary item.
- Keep `/staff/team` as a compatibility alias once `/staff/settings/team` reaches parity. Preserve `/staff/account`, `/staff/enter`, `/staff/invite`, and `/staff/password` and their sign-in and deep-link flows.
- Implement aliases with safe internal redirects for equivalent read routes only, preserving validated event/date scope. Do not redirect POST actions or private downloads to a mismatched endpoint. Keep old workflows available until their replacements match permissions and behavior.
- Deliver shared navigation, context and guards first; move read views and validate compatibility; reconcile and link customer identities; then cut over writes and enable dependent campaign and analytics workflows. Verify signed-out and role-restricted access, deep links, mobile navigation, a second event with isolated inventory, deduplication and consent withdrawal, revenue parity, checkout and check-in regressions, and sandbox/production isolation before retiring old surfaces.
