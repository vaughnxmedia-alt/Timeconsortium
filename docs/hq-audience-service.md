# HQ audience service

`src/lib/hq/audience.ts` is a server-only service. Authenticate and authorize the staff action or scheduled job before calling it. It derives the environment server-side; never pass a lane from the browser.

- `listSegments(): Promise<AudienceSegment[]>` returns approved shared definitions with `{ id, name, description }`. Stable IDs: `email-opt-ins`, `ticket-buyers`, `attended`, `waitlisted`.
- `eligibleEmails(segmentId: string, eventSlug: string): Promise<string[]>` returns distinct normalized email addresses, not contact objects. Supply `all`, `reverie-and-ember`, or a registered event slug. Unknown segments/scopes and unavailable consent storage fail closed. Resolve at delivery time; do not cache recipient lists for future sends.
- The recipient lookup requires a verified email point plus recorded express consent for promotional email, applied to the selected scope, and excludes suppression/withdrawal. For a specific event, a general opt-in also requires a link to that event. `all` requires organization-wide opt-in; event-only permission is never promoted to organization-wide permission. Buying, check-in, notify-list signups, and admission-specific waitlists are not promotional consent.

The CRM reads the original ticket/order/waitlist records as memberships. Records without evidence appear separately and are not matched by names or checkout email. Staff projects that ingest evidence should use the CRM migration contracts and store the real verification/consent evidence; never infer or backfill proof. The migration does not enable sending or create consent records.

## Data contracts

- `hq_resolve_verified_contact` resolves or creates a contact from independent proof of control. It normalizes email with trim and lowercase only; SMS values must already use E.164. It does not attach purchases, passes, or waitlists. A trusted ingestion workflow records independently evidenced associations in `hq_contact_source_links`. The pass roster stores the order contact today, not individual holder identities.
- `hq_marketing_permissions` stores append-only decisions by contact point, purpose, and event. An organization-wide withdrawal takes precedence; an event-specific withdrawal also blocks that event and `all`. The service checks Marketing’s keyed email block ledger (unsubscribe, complaint, hard bounce). If blocks exist but the environment’s address key is unavailable, recipient resolution fails closed.
- `/staff/audience/contacts.csv` uses the same event/search filters as the directory. It requires a password-enabled owner session, records the actor and row count before returning the CSV, and rejects exports over 5,000 rows. Searches and email addresses are not written to the export audit.

There is no public verification/opt-in collection or staff identity-linking flow in this change. Historical records are visible without being treated as verified contacts, and confirmed-person attendance requires an independently linked pass. Reverie & Ember is the only connected ticket ledger; future events require event-specific ticket and roster records before their operational screens can be enabled.
