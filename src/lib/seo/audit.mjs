import { parse } from "parse5";
import {
  canonicalUrl, CRAWL_DISALLOWS, isPublicSitemapUrl, PUBLIC_PAGES, PUBLIC_REDIRECTS,
  scopedPages, SITE_ORIGIN, SITEMAP_PATH,
} from "./policy.mjs";

const issue = (severity, message) => ({ severity, message });
const problem = (message) => issue("action", message);
const review = (message) => issue("review", message);
const noindex = (value) => /(?:^|[\s,:])noindex(?:$|[\s,;])|(?:^|[\s,:])none(?:$|[\s,;])/i.test(value ?? "");

function elements(node, match, output = []) {
  if (match(node)) output.push(node);
  for (const child of node.childNodes ?? []) elements(child, match, output);
  return output;
}

function attr(node, name) {
  return node?.attrs?.find((item) => item.name === name)?.value;
}

function text(node) {
  return node?.nodeName === "#text" ? node.value : (node?.childNodes ?? []).map(text).join("");
}

export function inspectPage(path, html, headers = new Headers()) {
  const doc = parse(html);
  const head = elements(doc, (node) => node.tagName === "head")[0];
  const all = (tag) => elements(doc, (node) => node.tagName === tag);
  const inHead = (tag) => elements(head, (node) => node.tagName === tag);
  const metas = inHead("meta");
  const meta = (type, key) => metas.filter((node) => attr(node, type)?.toLowerCase() === key);
  const title = text(inHead("title")[0]).trim();
  const description = attr(meta("name", "description")[0], "content")?.trim() ?? "";
  const canonicals = inHead("link").filter((node) => attr(node, "rel")?.toLowerCase().split(/\s+/).includes("canonical"));
  const canonical = attr(canonicals[0], "href");
  const h1 = all("h1").map((node) => text(node).trim());
  const robots = metas.filter((node) => /^(robots|googlebot|bingbot)$/i.test(attr(node, "name") ?? ""))
    .map((node) => attr(node, "content") ?? "");
  const robotsHeader = headers.get("x-robots-tag");
  const blocked = [...robots, robotsHeader].some(noindex);
  const findings = [];
  if (!title || inHead("title").length !== 1) findings.push(problem("Expected exactly one non-empty title."));
  if (!description || meta("name", "description").length !== 1) findings.push(review("Expected one non-empty meta description."));
  if (canonicals.length !== 1 || canonical !== canonicalUrl(path)) findings.push(problem("Canonical is absent, repeated, or differs from the intended public URL."));
  if (blocked) findings.push(problem("This public landing page exposes a noindex directive."));
  if (h1.length !== 1 || !h1[0]) findings.push(review("Review primary heading: expected one descriptive H1."));
  if (!meta("property", "og:image").length || !meta("property", "og:title").length) findings.push(review("Open Graph image or title is missing."));
  const missingAlt = all("img").filter((node) => attr(node, "alt") === undefined).length;
  if (missingAlt) findings.push(review(`${missingAlt} image(s) omit the alt attribute. Decorative images may use empty alt.`));

  const schemas = [];
  let invalidJsonLd = 0;
  const register = (value) => {
    if (Array.isArray(value)) return value.forEach(register);
    if (!value || typeof value !== "object") return;
    if (value["@graph"]) register(value["@graph"]);
    if (value["@type"]) schemas.push(value);
  };
  for (const script of all("script").filter((node) => attr(node, "type")?.toLowerCase() === "application/ld+json")) {
    try { register(JSON.parse(text(script))); } catch { invalidJsonLd++; }
  }
  if (invalidJsonLd) findings.push(problem(`${invalidJsonLd} JSON-LD script(s) could not be parsed.`));
  const eventSchemas = schemas.filter((item) => [item["@type"]].flat().includes("Event"));
  const eventCanonical = canonicalUrl("/reverie-and-ember");
  let eventFacts = null;
  if (path === "/reverie-and-ember") {
    if (eventSchemas.length !== 1) findings.push(problem("The canonical event page should contain exactly one Event node."));
    const schema = eventSchemas[0];
    if (schema) {
      if (schema.url !== eventCanonical || schema["@id"] !== `${eventCanonical}#event` ||
        typeof schema.name !== "string" || !schema.name || !/^\d{4}-\d{2}-\d{2}/.test(schema.startDate ?? "") ||
        !schema.location?.name || !schema.location?.address?.addressLocality) {
        findings.push(problem("Event identity, date or place is incomplete."));
      }
      if (!schema.location?.address?.streetAddress || !schema.location?.address?.postalCode) {
        findings.push(review("Street address and postal code are not in the markup. Verify with the event owner before adding them."));
      }
      if (schema.offers && ![schema.offers].flat().every((offer) =>
        offer?.["@type"] === "Offer" && offer.url === canonicalUrl("/tickets") &&
        typeof offer.priceCurrency === "string" && Number(offer.price) > 0 &&
        offer.availability === "https://schema.org/InStock"
      )) findings.push(problem("Check Event offer URL, price, currency and availability."));
      const readCopy = (node) => {
        if (["script", "style", "template", "noscript"].includes(node?.tagName) || attr(node, "hidden") !== undefined) return "";
        return node?.nodeName === "#text" ? node.value : (node?.childNodes ?? []).map(readCopy).join(" ");
      };
      const main = all("main")[0];
      const copy = readCopy(main).replace(/\s+/g, " ").trim().toLowerCase();
      const timestamp = Date.parse(typeof schema.startDate === "string" ? schema.startDate.slice(0, 10) : "");
      const date = Number.isFinite(timestamp) ? new Intl.DateTimeFormat("en-US", {
        timeZone: "UTC", month: "long", day: "numeric", year: "numeric",
      }).format(timestamp) : "";
      const matched = (fact) => typeof fact === "string" && Boolean(fact.trim()) && copy.includes(fact.trim().toLowerCase());
      eventFacts = { name: matched(schema.name), date: matched(date), venue: matched(schema.location?.name) };
      if (Object.values(eventFacts).some((present) => !present)) {
        findings.push(review("Confirm the Event name, date and venue match the main copy readers see."));
      }
    }
  } else if (eventSchemas.length) {
    findings.push(review("Event markup should be owned by the canonical event page."));
  }
  return {
    title, description, canonical, h1, blocked, invalidJsonLd, eventFacts,
    types: schemas.flatMap((item) => [item["@type"]].flat().filter((type) => typeof type === "string")),
    offerCount: eventSchemas.flatMap((item) => item.offers ?? []).length,
    findings,
  };
}

export function inspectRobots(text) {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim()).filter(Boolean);
  const sitemap = lines.filter((line) => /^sitemap\s*:/i.test(line)).map((line) => line.slice(line.indexOf(":") + 1).trim());
  const findings = [];
  if (!sitemap.includes(`${SITE_ORIGIN}${SITEMAP_PATH}`)) findings.push(problem("Robots does not advertise the canonical sitemap."));
  let agents = [];
  let rulesStarted = false;
  const wildcardRules = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const directive = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (directive === "user-agent") {
      if (rulesStarted) agents = [];
      rulesStarted = false;
      agents.push(value);
    } else if (directive === "allow" || directive === "disallow") {
      rulesStarted = true;
      if (agents.includes("*")) wildcardRules.push({ directive, value });
    }
  }
  for (const path of CRAWL_DISALLOWS) {
    if (!wildcardRules.some((rule) => rule.directive === "disallow" && rule.value === path)) {
      findings.push(review(`Expected a wildcard Disallow for ${path}.`));
    }
  }
  if (wildcardRules.some((rule) => rule.directive === "disallow" && rule.value === "/")) {
    findings.push(problem("A wildcard Disallow covers the public site. Review any exceptions."));
  }
  return { findings, canonicalSitemap: sitemap.includes(`${SITE_ORIGIN}${SITEMAP_PATH}`) };
}

function locs(xml) {
  return elements(parse(xml, { scriptingEnabled: false }), (node) => node.tagName === "loc").map((node) => text(node).trim());
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
async function body(response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let data = "";
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      total += part.value.byteLength;
      if (total > MAX_BODY_BYTES) throw new Error("Response exceeded the audit size limit");
      data += decoder.decode(part.value, { stream: true });
    }
    return data + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Targets are code-owned allowlists; response redirects are inspected, never followed. */
export async function auditSite({ scope = "all", origin = SITE_ORIGIN, fetcher = fetch } = {}) {
  const url = new URL(origin);
  if (url.origin !== origin || (origin !== SITE_ORIGIN && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))) {
    throw new TypeError("Audit target must be the canonical site or an explicit loopback development server");
  }
  const startedAt = new Date().toISOString();
  const pages = scopedPages(scope);
  const redirects = PUBLIC_REDIRECTS.filter((entry) => scope === "all" || entry.event === scope);
  const selected = pages.length > 0;
  const request = async (path, read = true) => {
    const start = performance.now();
    try {
      const response = await fetcher(`${origin}${path}`, {
        redirect: "manual", signal: AbortSignal.timeout(6000),
        headers: { "User-Agent": "TimelessSearchAudit/1.0" },
      });
      if ((!read || !response.ok) && response.body) await response.body.cancel().catch(() => {});
      return {
        status: response.status, headers: response.headers,
        html: read && response.ok ? await body(response) : "",
        durationMs: Math.round(performance.now() - start),
      };
    } catch {
      return { status: null, headers: new Headers(), html: "", durationMs: null };
    }
  };
  const allowedSitemap = (value) => {
    try {
      const parsed = new URL(value);
      return parsed.origin === SITE_ORIGIN && !parsed.username && !parsed.password && !parsed.search &&
        !parsed.hash && /^\/sitemap-[0-9]{1,3}\.xml$/.test(parsed.pathname);
    } catch { return false; }
  };
  const robotsAudit = async () => {
    if (!selected) return null;
    const result = await request("/robots.txt");
    return result.status === 200
      ? { status: result.status, ...inspectRobots(result.html) }
      : { status: result.status, findings: [problem("Could not read the public robots file.")] };
  };
  const sitemapAudit = async () => {
    if (!selected) return null;
    const index = await request(SITEMAP_PATH);
    const children = [...new Set(locs(index.html))];
    const findings = [];
    if (index.status !== 200 || !children.length) findings.push(problem("Could not read the sitemap index or it contains no child sitemap."));
    if (children.length > 5 || children.some((child) => !allowedSitemap(child))) {
      findings.push(problem("Unexpected sitemap child URL or count. The audit will not follow those entries."));
    }
    const results = await Promise.all(children.filter(allowedSitemap).slice(0, 5).map((child) => request(new URL(child).pathname)));
    if (results.some((result) => result.status !== 200)) findings.push(problem("One or more child sitemaps could not be read."));
    const locations = results.flatMap(({ html }) => locs(html));
    const valid = new Set(locations.filter(isPublicSitemapUrl));
    if (locations.some((value) => !isPublicSitemapUrl(value))) findings.push(problem("The sitemap contains URLs outside the public allowlist."));
    if (locations.length !== new Set(locations).size) findings.push(review("The sitemap contains duplicate URLs."));
    const missing = (scope === "all" ? PUBLIC_PAGES : pages).filter((page) => !valid.has(canonicalUrl(page.path))).map(({ path }) => path);
    if (missing.length) findings.push(problem("Some approved landing pages are missing from the sitemap."));
    return { status: index.status, children: results.length, scopedPaths: pages.filter((page) => valid.has(canonicalUrl(page.path))).map(({ path }) => path), missing, findings };
  };
  const [results, redirectResults, robots, sitemap] = await Promise.all([
    Promise.all(pages.map(async ({ path, label }) => {
      const response = await request(path);
      return { path, label, status: response.status, durationMs: response.durationMs,
        ...(response.status === 200 && /^text\/html\b/i.test(response.headers.get("content-type") ?? "")
          ? inspectPage(path, response.html, response.headers)
          : { findings: [problem(response.status === null ? "Public page probe timed out or could not connect." : "Expected a 200 HTML response.")] }) };
    })),
    Promise.all(redirects.map(async ({ path, destination }) => {
      const result = await request(path, false);
      const location = result.headers.get("location");
      let matches = false;
      try {
        matches = new URL(location || "", origin).href === new URL(destination, origin).href ||
          new URL(location || "", origin).href === new URL(destination, SITE_ORIGIN).href;
      } catch { /* malformed destinations do not pass */ }
      const good = (result.status === 301 || result.status === 308) && matches;
      return { path, destination, status: result.status, matches,
        findings: good ? [] : [problem("Expected a permanent redirect to the documented destination.")] };
    })),
    robotsAudit(),
    sitemapAudit(),
  ]);
  const findings = [...results, ...redirectResults, robots, sitemap].filter(Boolean).flatMap((record) => record.findings);
  const duplicates = new Map();
  for (const page of results) {
    if (!page.title) continue;
    const group = duplicates.get(page.title) ?? [];
    group.push(page.path);
    duplicates.set(page.title, group);
  }
  for (const paths of duplicates.values()) {
    if (paths.length > 1) findings.push(review(`Duplicate page title: ${paths.join(", ")}.`));
  }
  return { startedAt, origin, scope, pages: results, redirects: redirectResults, robots, sitemap, findings };
}
