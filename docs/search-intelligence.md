# SEO & Search Intelligence

The private department at `/staff/seo` uses existing HQ sessions and event selection. Owners can run live public checks and read configured providers. These requests are same-origin POSTs; they do not publish changes, retain results in HQ, submit sitemaps or request indexing. Normal report pages and responses are marked no-store and noindex. An unknown event or a future event without public landing pages does not fall back to Reverie & Ember.

## What is measured

- Search Console: finalized Web clicks, impressions, CTR and average position, filtered to explicitly approved canonical landing pages. Reports use Pacific Time; the default is 28 days ending three days ago. Query rows omit terms withheld by Google and are limited to the top 25 returned by the provider. URL Inspection reports Google's indexed copy, not a live check or the complete Indexing report. Sitemap status is read-only and site-wide.
- Page SEO: configured titles and descriptions; live HTML checks titles, canonicals, noindex, primary headings, Open Graph, alt attributes, and JSON-LD parse and consistency checks. Event facts are compared against the main HTML copy, not browser-rendered visibility. This is not a full crawler or a search engine validation service.
- Crawlers and sitemaps: the code-owned public allowlist determines probes and sitemap inclusion. Staff, transactional routes, `/tickets` while the temporary production funnel preview exists, and redirect-only paths are excluded. The deployed sitemap index, allowlisted child files and robots policy are probed, without following arbitrary redirects.
- Performance: separate exact-URL, device-specific CrUX field percentiles and Lighthouse lab results. No field data and provider errors are reported as unavailable; they are not zero and are not replaced with the origin average.
- AI visibility: public-content readiness checks and a source link for attributable Bing AI Performance citations. HQ does not have a citation feed, automated prompt monitoring, historical citation or ranking storage, or a method for isolating Google's AI features from combined Web search metrics.

## Owner setup

Provider reads are disabled outside `VERCEL_ENV=production`. Presence of a credential indicates configuration only; a successful read is how to verify access. No provider settings are changed by HQ.

- Google Search Console: enable the Search Console API in a Google Cloud project, use a service account with read access to the already verified property, and supply server-only `SEO_GOOGLE_SERVICE_ACCOUNT_EMAIL` and `SEO_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`. The property defaults to `sc-domain:timelessconsortium.com`; `SEO_SEARCH_CONSOLE_PROPERTY=https://www.timelessconsortium.com/` is the supported URL-prefix alternative. Private key values can use actual line breaks or escaped `\n`. Never add the key to source control or expose it to client code.
- Set a server-only `SEO_CRUX_API_KEY` for the Chrome UX Report API and/or `SEO_PAGESPEED_API_KEY` for the PageSpeed Insights API. Restrict each key to its intended API. Without an applicable service, the report is unavailable.
- Supply `SEO_BING_WEBMASTER_API_KEY` from Bing Webmaster Tools for a server-only check that the canonical site is accessible and verified. Bing citation and other reporting, search engine ownership verification, and crawler policy changes are handled outside HQ. A sitemap read does not perform registration or submission.

## Repeatable checks

`npm run audit:seo` checks the canonical public site. For local checks, start Astro and run `npm run audit:seo -- --origin http://127.0.0.1:4321`. Add `--event reverie-and-ember` to scope page and redirect checks. Shared sitemap/robots policies still apply. The report is JSON on stdout (invoke `node scripts/seo-audit.mjs` directly for artifact capture). Exit code 1 means actionable findings; code 2 means invalid invocation. The command can be called from a scheduled CI runner that keeps previous artifacts; scheduling, retention and remediation tracking are not turned on by this change.

## Public metadata integration

`src/lib/seo/policy.mjs` supplies `pageMetadata({ path, title, description, robots, nonProduction, image, imageAlt })`. In `src/layouts/Base.astro`, keep consent handling intact and replace the independent canonical/image construction with this helper. Pass `image: site.shareImage`, `imageAlt: site.shareImageAlt` and `nonProduction: Boolean(process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production")`. Read back `canonical`, `image`, `imageAlt` and the effective `robots` for the existing head tags; retain the current `title` and `description` tags. This applies noindex to rendered preview deployments and private HTML by default. Keep infrastructure-level preview access protection in place (robots directives are not access control).

`EventSchema.astro` is rendered by the canonical `/reverie-and-ember` route. It is an `application/ld+json` script and is valid in the page body. Remove the now-unused `eventSchema` prop, import and conditional render from `Base.astro`; adding the schema there as well would create duplicate Event nodes. Event markup omits unverified street/postal addresses and exact start/end times. It does not expose capacity or inventory counts and offers are omitted outside approved, live, available ticket sales. No ticket launch, payment, catalog or approval settings are altered.
