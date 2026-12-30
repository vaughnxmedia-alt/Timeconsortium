export const CONSENT_COOKIE = "tc_analytics_choice_v1";
export const SESSION_COOKIE = "tc_analytics_session_v1";
export const VISITOR_COOKIE = "tc_analytics_browser_v1";
export const CONSENT_AGE = 180 * 24 * 60 * 60;
export const SESSION_AGE = 30 * 60;
export const VISITOR_AGE = 90 * 24 * 60 * 60;
export const BUILTIN_EVENT = "reverie-and-ember";
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Only known, public documents. Never normalize arbitrary paths, order tokens,
// form values, or private/staff/checkout URLs into reportable paths.
const paths = new Map([
  ["/", null],
  ["/about", null],
  ["/discover/namibia-editorial", null],
  ["/partner-with-us", null],
  ["/vendor-hub", null],
  ["/vendor-hub/request", null],
  ["/reverie-and-ember", BUILTIN_EVENT],
  ["/tickets", BUILTIN_EVENT],
]);

export function publicPage(path) {
  return paths.has(path) ? { path, event: paths.get(path) } : null;
}

// Directory-style Astro prerender URLs have a trailing slash even when the
// public navigation URL does not. Normalization is for documents, not ingest.
export function publicDocument(path) {
  return publicPage(/^\/[a-z][a-z0-9/-]*\/$/.test(path) ? path.slice(0, -1) : path);
}

const domain = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const matchesDomain = (host, base) => host === base || host.endsWith(`.${base}`);
const search = [
  /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/,
  /^(?:[a-z0-9-]+\.)*yahoo\.(?:com|[a-z]{2}|co\.[a-z]{2})$/,
];
const engines = ["bing.com", "duckduckgo.com", "search.brave.com", "baidu.com", "yandex.com", "yandex.ru", "ecosia.org"];
const assistants = ["chatgpt.com", "chat.openai.com", "perplexity.ai", "claude.ai", "gemini.google.com", "copilot.microsoft.com", "grok.com", "you.com", "poe.com"];
const social = ["instagram.com", "facebook.com", "threads.net", "tiktok.com", "linkedin.com", "pinterest.com", "x.com", "t.co", "twitter.com", "youtube.com", "youtu.be", "reddit.com"];
const siteHosts = ["timelessconsortium.com", "timeconsortium.vercel.app"];

export function safeReferrer(value, ownHost) {
  if (typeof value !== "string" || value.length > 150) return "";
  const host = value.toLowerCase();
  return domain.test(host) && host !== ownHost && !siteHosts.some((base) => matchesDomain(host, base))
    ? host : "";
}

const campaignKey = /^[a-z0-9][a-z0-9_-]{0,59}$/i;

export function campaignTag(value) {
  return typeof value === "string" && campaignKey.test(value) ? value.toLowerCase() : "";
}

export function attribution(input, ownHost) {
  const referrer = safeReferrer(input.referrer, ownHost);
  const source = campaignTag(input.source);
  const medium = campaignTag(input.medium);
  const campaign = campaignTag(input.campaign);
  let channel = "Direct / unattributed";
  if (["cpc", "ppc", "paid", "paid_search", "paid_social", "display"].includes(medium)) channel = "Paid campaign";
  else if (medium === "email" || medium === "sms") channel = medium === "email" ? "Email" : "SMS";
  else if (assistants.some((base) => matchesDomain(referrer, base))) channel = "AI assistant referral";
  else if (search.some((rule) => rule.test(referrer)) || engines.some((base) => matchesDomain(referrer, base))) channel = "Organic search";
  else if (["social", "organic_social"].includes(medium) || social.some((base) => matchesDomain(referrer, base))) channel = "Social";
  else if (source || medium || campaign) channel = "Tagged campaign";
  else if (referrer) channel = "Other referral";
  return { referrer, source, medium, campaign, channel };
}

export function geography(headers, isVercel) {
  if (!isVercel) return { country: "", region: "" };
  const country = (headers.get("x-vercel-ip-country") ?? "").toUpperCase();
  const region = (headers.get("x-vercel-ip-country-region") ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || ["XX", "ZZ"].includes(country)) return { country: "", region: "" };
  return { country, region: /^[A-Z0-9]{1,3}$/.test(region) ? region : "" };
}

export const ZONE = "America/Chicago";
const dayMs = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const stamp = (value) => {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && iso(ms) === value ? ms : null;
};

export function dateContext(params, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).filter((part) => ["year", "month", "day"].includes(part.type));
  const bits = Object.fromEntries(today.map(({ type, value }) => [type, value]));
  const latest = stamp(`${bits.year}-${bits.month}-${bits.day}`);
  const rawFrom = params.get("from") || null;
  const rawTo = params.get("to") || null;
  const end = rawTo === null ? latest : stamp(rawTo);
  const start = rawFrom === null && end !== null ? end - 29 * dayMs : stamp(rawFrom);
  if (start === null || end === null || start > end || end > latest || end - start >= 90 * dayMs) {
    return { error: "Choose a valid date range of up to 90 days that ends no later than today (Chicago time)." };
  }
  const duration = end - start + dayMs;
  return {
    from: iso(start), to: iso(end),
    previousFrom: iso(start - duration), previousTo: iso(start - dayMs),
  };
}

export function analyticsHref(path, { event, from, to }) {
  const query = new URLSearchParams({ event });
  if (from && to) {
    query.set("from", from);
    query.set("to", to);
  }
  return `${path}?${query}`;
}

export function csv(rows) {
  return rows.map((row) => row.map((field) => {
    let value = String(field ?? "");
    if (/^[\s]*[=+\-@]|^[\t\r\n]/.test(value)) value = `'${value}`;
    return `"${value.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n") + "\r\n";
}
