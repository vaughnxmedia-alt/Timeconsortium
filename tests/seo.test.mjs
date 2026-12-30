import { mkdtemp, readFile, rm } from "node:fs/promises";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import sitemap from "@astrojs/sitemap";
import { auditSite, inspectPage, inspectRobots } from "../src/lib/seo/audit.mjs";
import { eligibleEventOffers, eventJsonLd, serializeJsonLd } from "../src/lib/seo/metadata.mjs";
import {
  canonicalUrl, isPublicSitemapUrl, pageMetadata, PUBLIC_PAGES, scopedPages, SITE_ORIGIN,
} from "../src/lib/seo/policy.mjs";
import {
  analyticsRequest, bingSiteAccess, inspectIndex, performanceReport, providerConfig, providerStatus, searchDates, searchReport,
} from "../src/lib/seo/providers.mjs";
import { SEO_SECTIONS, seoSection } from "../src/lib/seo/desk.mjs";

const slug = "reverie-and-ember";
const path = `/${slug}`;
const event = { path, name: "Reverie & Ember", dateISO: "2027-03-20", venue: "Beaumont Botanical Gardens", locality: "Beaumont", region: "TX" };
const site = { name: "Timeless Consortium", shareImage: "/og/reverie-ember.jpg" };
const options = { event, site, description: "A wedding and event experience." };
const page = (pathname, data = undefined, title = pathname) => `<!doctype html><html lang="en"><head>
  <title>${title}</title><meta name="description" content="Correct summary.">
  <link rel="canonical" href="${canonicalUrl(pathname)}">
  <meta property="og:image" content="/image.png"><meta property="og:title" content="${title}">
</head><body><main><h1>${pathname === path ? "Reverie &amp; Ember" : title}</h1>
  <p>March 20, 2027 at Beaumont Botanical Gardens</p>
  ${data ? `<script type="application/ld+json">${typeof data === "string" ? data : serializeJsonLd(data)}</script>` : ""}
</main></body></html>`;

test("canonical and sitemap policy constrain every public reporting URL", () => {
  assert.equal(canonicalUrl("/about/?utm_campaign=x#q"), `${SITE_ORIGIN}/about`);
  assert.throws(() => canonicalUrl("//elsewhere.test/"));
  assert.throws(() => canonicalUrl("/\\elsewhere.test/"));
  assert.equal(scopedPages("all").length, PUBLIC_PAGES.length);
  assert.ok(scopedPages(slug).every((item) => item.event === slug));
  assert.deepEqual(scopedPages("future-event"), []);
  for (const bad of ["/staff", "/404", "/tickets", "/tickets/checkout", "/tickets/order/token", "/the-evening", "/about?x=1", "/about#part"]) {
    assert.equal(isPublicSitemapUrl(`${SITE_ORIGIN}${bad}`), false, bad);
  }
  assert.equal(isPublicSitemapUrl("https://timelessconsortium.com/about"), false);
  assert.equal(isPublicSitemapUrl(`${SITE_ORIGIN}/partner-with-us`), true);
});

test("metadata defaults to noindex on preview and private HTML without affecting public pages", () => {
  const input = { title: "Test", description: "Description", image: "/og/share.jpg", imageAlt: "Alt" };
  assert.deepEqual(pageMetadata({ ...input, path: "/about?x=1" }), {
    title: input.title, description: input.description, canonical: `${SITE_ORIGIN}/about`,
    image: `${SITE_ORIGIN}/og/share.jpg`, imageAlt: "Alt", robots: undefined,
  });
  for (const path of ["/staff", "/staff/seo", "/404", "/tickets/checkout", "/tickets/order/a", "/api/tickets/status"]) {
    assert.equal(pageMetadata({ ...input, path }).robots, "noindex, nofollow");
  }
  assert.equal(pageMetadata({ ...input, path: "/", nonProduction: true, robots: "index" }).robots, "noindex, nofollow");
});

test("Event offers are absent before launch, in preview, when unapproved, or without live inventory", () => {
  const gate = { lane: "production", phase: "open", passed: true, preview: false, launchAt: "2027-01-01T00:00:00-06:00", now: Date.parse("2027-01-01T06:00:00Z") };
  const source = [
    { category: "ga", status: "available", priceCents: 8750, max: 100 },
    { category: "vip", status: "sold_out", priceCents: null, max: 0 },
    { category: "vip", status: "reserved", priceCents: 9500, max: 0 },
    { category: "vip", status: "available", priceCents: 0, max: 0 },
  ];
  assert.deepEqual(eligibleEventOffers(gate, source), [{ category: "ga", priceCents: 8750 }]);
  for (const patch of [
    { lane: "sandbox" }, { preview: true }, { passed: false }, { phase: "closed" },
    { phase: "ended" }, { now: gate.now - 1 }, { now: NaN }, { launchAt: "bad" },
  ]) assert.deepEqual(eligibleEventOffers({ ...gate, ...patch }, source), []);
  assert.equal(eventJsonLd(options).offers, undefined);
  const data = eventJsonLd({ ...options, offers: [{ name: "General Admission", priceCents: 8750 }] });
  assert.equal(data.startDate, "2027-03-20");
  assert.equal(data.location.address.streetAddress, undefined);
  assert.equal(data["@id"], `${canonicalUrl(path)}#event`);
  assert.deepEqual(data.offers, [{
    "@type": "Offer", name: "General Admission", url: `${SITE_ORIGIN}/tickets`,
    price: "87.50", priceCurrency: "USD", availability: "https://schema.org/InStock",
  }]);
});

test("JSON-LD safely round trips strings, and live markup distinguishes errors and reviews", () => {
  const value = { test: "</script><p>A & B\u2028\u2029" };
  const serialized = serializeJsonLd(value);
  assert.ok(!/[<>&\u2028\u2029]/.test(serialized));
  assert.deepEqual(JSON.parse(serialized), value);
  const report = inspectPage(path, page(path, eventJsonLd(options)));
  assert.deepEqual(report.types, ["Event"]);
  assert.deepEqual(report.eventFacts, { name: true, date: true, venue: true });
  assert.deepEqual(report.findings.map(({ severity }) => severity), ["review"]);
  const rejected = inspectPage(path, page(path, "{broken"), new Headers({ "X-Robots-Tag": "Googlebot: noindex" }));
  assert.equal(rejected.blocked, true);
  assert.equal(rejected.invalidJsonLd, 1);
  assert.equal(rejected.findings.filter(({ severity }) => severity === "action").length, 3);
});

test("robots and dashboard routes reflect the published policy", async () => {
  const robots = await readFile(new URL("../public/robots.txt", import.meta.url), "utf8");
  assert.deepEqual(inspectRobots(robots).findings, []);
  assert.ok(inspectRobots("User-agent: *\nDisallow: /\n").findings.some((item) => item.severity === "action"));
  assert.equal(seoSection(undefined), "overview");
  for (const section of Object.keys(SEO_SECTIONS).filter((item) => item !== "overview")) assert.equal(seoSection(section), section);
  assert.equal(seoSection("__proto__"), null);
  assert.equal(seoSection("search/extra"), null);
});

test("Astro sitemap emits each approved canonical exactly once and excludes private and preview pages", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tc-sitemap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const approved = PUBLIC_PAGES.map(({ path }) => canonicalUrl(path));
  const { hooks } = sitemap({ filter: isPublicSitemapUrl, customPages: approved });
  const logger = { info() {}, warn: (warning) => assert.fail(warning) };
  await hooks["astro:config:done"]({ config: { site: SITE_ORIGIN, base: "/", trailingSlash: "never", build: { format: "directory" } } });
  hooks["astro:routes:resolved"]({ routes: [] });
  await hooks["astro:build:done"]({
    dir: pathToFileURL(dir), logger,
    pages: ["/", "/about", "/staff/seo", "/tickets", "/tickets/order/private", "/the-evening"].map((pathname) => ({ pathname })),
  });
  const index = await readFile(join(dir, "sitemap-index.xml"), "utf8");
  assert.match(index, /https:\/\/www\.timelessconsortium\.com\/sitemap-0\.xml/);
  const child = await readFile(join(dir, "sitemap-0.xml"), "utf8");
  assert.deepEqual([...child.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]).sort(), [...approved].sort());
});

test("Astro sitemap emits each approved canonical exactly once and excludes private and preview pages", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tc-sitemap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const approved = PUBLIC_PAGES.map(({ path }) => canonicalUrl(path));
  const { hooks } = sitemap({ filter: isPublicSitemapUrl, customPages: approved });
  const logger = { info() {}, warn: (warning) => assert.fail(warning) };
  await hooks["astro:config:done"]({ config: { site: SITE_ORIGIN, base: "/", trailingSlash: "never", build: { format: "directory" } } });
  hooks["astro:routes:resolved"]({ routes: [] });
  await hooks["astro:build:done"]({
    dir: pathToFileURL(dir), logger,
    pages: ["/", "/about", "/staff/seo", "/tickets", "/tickets/order/private", "/the-evening"].map((pathname) => ({ pathname })),
  });
  const index = await readFile(join(dir, "sitemap-index.xml"), "utf8");
  assert.match(index, /https:\/\/www\.timelessconsortium\.com\/sitemap-0\.xml/);
  const child = await readFile(join(dir, "sitemap-0.xml"), "utf8");
  assert.deepEqual([...child.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]).sort(), [...approved].sort());
});

test("site audit uses allowlisted public probes, flags unexpected sitemap entries, and never follows redirects", async () => {
  const seen = [];
  const robots = await readFile(new URL("../public/robots.txt", import.meta.url), "utf8");
  const responses = {
    "/robots.txt": () => new Response(robots),
    "/sitemap-index.xml": () => new Response(`<sitemapindex>
      <sitemap><loc>${SITE_ORIGIN}/sitemap-0.xml</loc></sitemap>
      <sitemap><loc>https://unapproved.test/sitemap-1.xml</loc></sitemap></sitemapindex>`),
    "/sitemap-0.xml": () => new Response(`<urlset>${PUBLIC_PAGES.map((item) => `<url><loc>${canonicalUrl(item.path)}</loc></url>`).join("")}
      <url><loc>${SITE_ORIGIN}/tickets/order/secret</loc></url></urlset>`),
    "/the-evening": () => new Response(null, { status: 301, headers: { location: `${path}#itinerary` } }),
  };
  const report = await auditSite({ scope: slug, fetcher: async (target, init) => {
    const url = new URL(target);
    seen.push(url);
    assert.equal(url.origin, SITE_ORIGIN);
    assert.equal(init.redirect, "manual");
    const response = responses[url.pathname];
    return response ? response() : new Response(page(url.pathname, url.pathname === path ? eventJsonLd(options) : null), {
      headers: { "content-type": "text/html; charset=UTF-8" },
    });
  } });
  assert.deepEqual(report.pages.map((item) => item.path), scopedPages(slug).map((item) => item.path));
  assert.equal(report.redirects[0].matches, true);
  assert.deepEqual(report.sitemap.missing, []);
  assert.equal(report.sitemap.findings.filter(({ severity }) => severity === "action").length, 2);
  assert.ok(!seen.some((url) => url.pathname.startsWith("/tickets") || url.pathname.startsWith("/staff")));
  await assert.rejects(auditSite({ origin: "https://unapproved.test" }));
});

test("Search Console query uses final Web data, Pacific dates and an exact event page filter", () => {
  const now = new Date("2026-12-30T06:00:00Z"); // December 29 in California
  const defaults = searchDates(null, null, now);
  assert.deepEqual(defaults, { startDate: "2026-11-29", endDate: "2026-12-26" });
  assert.equal(searchDates("2026-02-31", null, now), null);
  assert.equal(searchDates("2026-10-01", "2026-12-29", now), null);
  assert.equal(searchDates("2026-12-14", "2026-12-12", now), null);
  const body = analyticsRequest(slug, defaults, "query");
  assert.equal(body.dataState, "final");
  assert.equal(body.type, "web");
  const filter = new RegExp(body.dimensionFilterGroups[0].filters[0].expression);
  assert.ok(filter.test(`${SITE_ORIGIN}${path}`));
  assert.ok(!filter.test(`${SITE_ORIGIN}/about`));
  assert.ok(!filter.test(`${SITE_ORIGIN}${path}/checkout`));
  assert.equal(analyticsRequest("future-event", defaults, null), null);
});

test("search providers do not read production credentials in previews or unapproved landing pages", async () => {
  const fixture = { SEO_GOOGLE_SERVICE_ACCOUNT_EMAIL: "seo@example.test", SEO_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "configured" };
  const config = providerConfig((key) => fixture[key] ?? "");
  const fetcher = () => { throw new Error("Should not call the provider"); };
  assert.equal(providerStatus(config).search, false);
  const dates = searchDates(null, null);
  assert.equal((await searchReport(config, { scope: "all", dates, dimensions: ["query"] }, fetcher)).state, "unavailable");
  const enabled = { ...config, production: true };
  assert.equal((await inspectIndex(enabled, slug, "/tickets/checkout", fetcher)).state, "unavailable");
  assert.equal(await performanceReport(enabled, "all", "/staff", "mobile", fetcher), null);
});

test("authenticated Search Console reads preserve measured zeroes and distinguish empty reports", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = { production: true, property: "sc-domain:timelessconsortium.com", email: "seo@example.test",
    key: privateKey.export({ type: "pkcs8", format: "pem" }) };
  const read = async (target, init) => {
    if (new URL(target).hostname === "oauth2.googleapis.com") {
      const jwt = init.body.get("assertion");
      const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8"));
      assert.equal(claims.scope, "https://www.googleapis.com/auth/webmasters.readonly");
      return Response.json({ access_token: "mock-read-token" });
    }
    assert.equal(init.headers.authorization, "Bearer mock-read-token");
    return Response.json(JSON.parse(init.body).dimensions.length ? {} : { rows: [{ clicks: 0, impressions: 12, ctr: 0, position: 4.12 }] });
  };
  const report = await searchReport(config, { scope: "all", dates: searchDates(null, null), dimensions: [null, "query"] }, read);
  assert.equal(report.state, "ok");
  assert.equal(report.rows.total[0].clicks, 0);
  assert.deepEqual(report.rows.query, []);
});

test("Bing access check reports only the canonical property and surfaces unverified access", async () => {
  const config = { production: true, bingKey: "test-key" };
  const fixture = [{ Url: "https://another-property.test/", IsVerified: true }, { Url: `${SITE_ORIGIN}/`, IsVerified: false }];
  const result = await bingSiteAccess(config, async (url, init) => {
    assert.equal(url.origin, "https://ssl.bing.com");
    assert.equal(url.pathname, "/webmaster/api.svc/json/GetUserSites");
    assert.equal(url.searchParams.get("apikey"), "test-key");
    assert.equal(init.redirect, "error");
    return Response.json({ d: fixture });
  });
  assert.equal(result.state, "ok");
  assert.equal(result.verified, false);
  assert.ok(!JSON.stringify(result).includes("another-property"));
  assert.equal((await bingSiteAccess(config, async () => Response.json({ d: fixture.slice(0, 1) }))).state, "unavailable");
});

test("performance separates field percentiles, lab values and missing data", async () => {
  const result = await performanceReport({ production: true, pageSpeedKey: "mock", cruxKey: "mock" }, slug, path, "mobile", async (url, init) => {
    if (url.hostname === "chromeuxreport.googleapis.com") {
      assert.equal(JSON.parse(init.body).formFactor, "PHONE");
      return Response.json({ record: { key: { url: canonicalUrl(path) }, metrics: {
        largest_contentful_paint: { percentiles: { p75: 1900 } },
        cumulative_layout_shift: { percentiles: { p75: "0.01" } },
      } } });
    }
    assert.equal(url.searchParams.get("strategy"), "mobile");
    return Response.json({ lighthouseResult: { finalDisplayedUrl: canonicalUrl(path), categories: { performance: { score: 0.96 } },
      audits: { "total-blocking-time": { numericValue: 0 } } } });
  });
  assert.equal(result.field.lcp, 1900);
  assert.equal(result.field.inp, null);
  assert.equal(result.field.cls, 0.01);
  assert.equal(result.lab.score, 96);
  assert.equal(result.lab.tbt, 0);
});
