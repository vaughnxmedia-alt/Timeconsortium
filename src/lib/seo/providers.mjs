import { createSign } from "node:crypto";
import { canonicalUrl, isPublicSitemapUrl, scopedPages, SITE_ORIGIN } from "./policy.mjs";

const DAY = 86_400_000;
const PROPERTY_OPTIONS = ["sc-domain:timelessconsortium.com", `${SITE_ORIGIN}/`];
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEARCH_API = "https://searchconsole.googleapis.com";
const ANALYTICS_API = "https://www.googleapis.com/webmasters/v3";
const PSI_API = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
const CRUX_API = "https://chromeuxreport.googleapis.com/v1/records:queryRecord";
const BING_SITE_API = "https://ssl.bing.com/webmaster/api.svc/json/GetUserSites";

function day(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

export function searchDates(from, to, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  const today = day(`${parts.year}-${parts.month}-${parts.day}`);
  const end = to ? day(to) : today - 3 * DAY;
  const start = from ? day(from) : end === null ? null : end - 27 * DAY;
  if (start === null || end === null || start > end || end >= today || end - start > 89 * DAY || start < today - 480 * DAY) return null;
  return { startDate: new Date(start).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10) };
}

export function analyticsRequest(scope, dates, dimension) {
  const pages = scopedPages(scope);
  if (!dates || ![null, "query", "page", "date"].includes(dimension) || !pages.length) return null;
  const escape = (literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    ...dates, type: "web", dataState: "final",
    dimensions: dimension ? [dimension] : [],
    aggregationType: "byPage",
    rowLimit: dimension === "date" ? 90 : dimension ? 25 : 1,
    dimensionFilterGroups: [{ filters: [{
      dimension: "page", operator: "includingRegex",
      expression: `^(?:${pages.map(({ path }) => escape(canonicalUrl(path))).join("|")})$`,
    }] }],
  };
}

export function providerConfig(read) {
  const property = read("SEO_SEARCH_CONSOLE_PROPERTY") || PROPERTY_OPTIONS[0];
  return {
    production: read("VERCEL_ENV") === "production",
    property: PROPERTY_OPTIONS.includes(property) ? property : "",
    email: read("SEO_GOOGLE_SERVICE_ACCOUNT_EMAIL"),
    key: read("SEO_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY"),
    pageSpeedKey: read("SEO_PAGESPEED_API_KEY"),
    cruxKey: read("SEO_CRUX_API_KEY"),
    bingKey: read("SEO_BING_WEBMASTER_API_KEY"),
  };
}

export function providerStatus(config) {
  return {
    search: config.production && Boolean(config.property && config.email && config.key),
    pageSpeed: config.production && Boolean(config.pageSpeedKey),
    crux: config.production && Boolean(config.cruxKey),
    bing: config.production && Boolean(config.bingKey),
  };
}

class ProviderError extends Error {
  constructor(status) {
    super("Provider request did not complete");
    this.status = status;
  }
}

async function requestJson(fetcher, url, init, timeout = 10000) {
  const response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderError(response.status);
  }
  return response.json();
}

function failure(error) {
  const status = error instanceof ProviderError ? error.status : null;
  if (status === 401 || status === 403) return { state: "error", message: "Provider denied access. Check the API enablement and read permissions." };
  if (status === 429) return { state: "error", message: "The provider rate-limited the request. Try again later." };
  return { state: "error", message: "The provider could not return a usable response. Try again later." };
}

function assertion(config, timestamp) {
  const base64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const message = `${base64({ alg: "RS256", typ: "JWT" })}.${base64({
    iss: config.email, scope: SCOPE, aud: TOKEN_URL, iat: timestamp, exp: timestamp + 3600,
  })}`;
  const signer = createSign("RSA-SHA256");
  signer.update(message);
  return `${message}.${signer.sign(config.key.replace(/\\n/g, "\n"), "base64url")}`;
}

async function accessToken(config, fetcher) {
  const result = await requestJson(fetcher, TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: assertion(config, Math.floor(Date.now() / 1000)),
    }),
  });
  if (typeof result.access_token !== "string" || !result.access_token) throw new ProviderError(null);
  return result.access_token;
}

const jsonPost = (auth, input) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
  body: JSON.stringify(input),
});

function searchRows(result) {
  if (!result.rows) return [];
  if (!Array.isArray(result.rows)) throw new ProviderError(null);
  return result.rows.map((row) => {
    if (![row.clicks, row.impressions, row.ctr, row.position].every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new ProviderError(null);
    }
    return { label: typeof row.keys?.[0] === "string" ? row.keys[0] : null, clicks: row.clicks,
      impressions: row.impressions, ctr: row.ctr, position: row.position };
  });
}

export async function searchReport(config, { scope, dates, dimensions }, fetcher = fetch) {
  if (!providerStatus(config).search) return { state: "unavailable", message: "Search Console is not configured in this environment." };
  const bodies = dimensions.map((dimension) => analyticsRequest(scope, dates, dimension));
  if (!bodies.length || bodies.some((body) => !body)) return { state: "unavailable", message: "Select a valid event and reporting period." };
  try {
    const token = await accessToken(config, fetcher);
    const endpoint = `${ANALYTICS_API}/sites/${encodeURIComponent(config.property)}/searchAnalytics/query`;
    const reports = await Promise.all(bodies.map(async (body, index) => {
      const result = await requestJson(fetcher, endpoint, jsonPost(token, body));
      const name = dimensions[index] ?? "total";
      const rows = searchRows(result).filter((row) => name !== "page" ||
        scopedPages(scope).some((page) => canonicalUrl(page.path) === row.label));
      return [name, rows];
    }));
    return { state: "ok", checkedAt: new Date().toISOString(), rows: Object.fromEntries(reports) };
  } catch (error) {
    return failure(error);
  }
}

export async function inspectIndex(config, scope, path, fetcher = fetch) {
  if (!providerStatus(config).search) return { state: "unavailable", message: "Search Console is not configured in this environment." };
  if (!scopedPages(scope).some((page) => page.path === path)) return { state: "unavailable", message: "Choose an approved URL in this event scope." };
  try {
    const token = await accessToken(config, fetcher);
    const result = await requestJson(fetcher, `${SEARCH_API}/v1/urlInspection/index:inspect`, jsonPost(token, {
      inspectionUrl: canonicalUrl(path), siteUrl: config.property, languageCode: "en-US",
    }));
    const index = result.inspectionResult?.indexStatusResult;
    if (!index) return { state: "unavailable", message: "Google returned no indexed URL result." };
    return { state: "ok", checkedAt: new Date().toISOString(), path,
      result: { verdict: index.verdict, coverage: index.coverageState, indexing: index.indexingState,
        robots: index.robotsTxtState, fetch: index.pageFetchState, lastCrawled: index.lastCrawlTime,
        googleCanonical: index.googleCanonical, userCanonical: index.userCanonical } };
  } catch (error) {
    return failure(error);
  }
}

export async function registeredSitemap(config, fetcher = fetch) {
  if (!providerStatus(config).search) return { state: "unavailable", message: "Search Console is not configured in this environment." };
  try {
    const token = await accessToken(config, fetcher);
    const result = await requestJson(fetcher, `${ANALYTICS_API}/sites/${encodeURIComponent(config.property)}/sitemaps`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const sitemap = Array.isArray(result.sitemap) && result.sitemap.find(({ path }) => path === `${SITE_ORIGIN}/sitemap-index.xml`);
    if (!sitemap) return { state: "unavailable", message: "The canonical sitemap was not returned by the Search Console property." };
    return { state: "ok", checkedAt: new Date().toISOString(), sitemap: {
      lastSubmitted: sitemap.lastSubmitted, lastDownloaded: sitemap.lastDownloaded,
      pending: sitemap.isPending, warnings: sitemap.warnings, errors: sitemap.errors,
    } };
  } catch (error) {
    return failure(error);
  }
}

export async function bingSiteAccess(config, fetcher = fetch) {
  if (!providerStatus(config).bing) return { state: "unavailable", message: "Bing Webmaster Tools is not configured in this environment." };
  try {
    const endpoint = new URL(BING_SITE_API);
    endpoint.searchParams.set("apikey", config.bingKey);
    const data = await requestJson(fetcher, endpoint);
    if (!Array.isArray(data.d)) throw new ProviderError(null);
    const matchingSite = data.d.find((item) => item?.Url === `${SITE_ORIGIN}/` || item?.Url === SITE_ORIGIN);
    if (!matchingSite) return { state: "unavailable", message: "Bing did not return the canonical site for this credential." };
    return { state: "ok", checkedAt: new Date().toISOString(),
      verified: typeof matchingSite.IsVerified === "boolean" ? matchingSite.IsVerified : null };
  } catch (error) {
    if (error instanceof ProviderError && error.status === 400) {
      return { state: "error", message: "Bing rejected the site access request. Check the API credential." };
    }
    return failure(error);
  }
}

const finite = (n) => typeof n === "number" && Number.isFinite(n) ? n : null;
const vitals = ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift"];

async function fieldData(fetcher, key, url, device) {
  try {
    const endpoint = new URL(CRUX_API);
    endpoint.searchParams.set("key", key);
    const data = await requestJson(fetcher, endpoint, jsonPost(null, {
      url, formFactor: device === "mobile" ? "PHONE" : "DESKTOP", metrics: vitals,
    }));
    if (!data.record?.metrics || data.record.key?.url !== url) return { state: "unavailable", message: "No field data for this exact URL and device." };
    const metrics = data.record.metrics;
    const cls = metrics.cumulative_layout_shift?.percentiles?.p75;
    return { state: "ok", period: data.record.collectionPeriod,
      lcp: finite(metrics.largest_contentful_paint?.percentiles?.p75),
      inp: finite(metrics.interaction_to_next_paint?.percentiles?.p75),
      cls: typeof cls === "string" && /^\d+(\.\d+)?$/.test(cls) ? finite(Number(cls)) : finite(cls) };
  } catch (error) {
    return error instanceof ProviderError && error.status === 404
      ? { state: "unavailable", message: "CrUX has no field sample for this URL and device." }
      : failure(error);
  }
}

async function labData(fetcher, key, url, device) {
  try {
    const endpoint = new URL(PSI_API);
    endpoint.search = new URLSearchParams({ key, url, strategy: device, category: "performance" }).toString();
    const data = await requestJson(fetcher, endpoint, undefined, 45_000);
    const result = data.lighthouseResult;
    if (!result || result.runtimeError || !result.finalDisplayedUrl || result.finalDisplayedUrl !== url) {
      return { state: "unavailable", message: "No successful Lighthouse run for this exact public URL." };
    }
    const score = finite(result.categories?.performance?.score);
    return { state: "ok", fetchedAt: result.fetchTime, score: score === null ? null : Math.round(score * 100),
      lcp: finite(result.audits?.["largest-contentful-paint"]?.numericValue),
      tbt: finite(result.audits?.["total-blocking-time"]?.numericValue),
      cls: finite(result.audits?.["cumulative-layout-shift"]?.numericValue) };
  } catch (error) {
    return failure(error);
  }
}

export async function performanceReport(config, scope, path, device, fetcher = fetch) {
  if (!scopedPages(scope).some((page) => page.path === path) || !["mobile", "desktop"].includes(device)) return null;
  const url = canonicalUrl(path);
  if (!isPublicSitemapUrl(url)) return null;
  const status = providerStatus(config);
  const [field, lab] = await Promise.all([
    status.crux ? fieldData(fetcher, config.cruxKey, url, device) : { state: "unavailable", message: "CrUX is not configured in this environment." },
    status.pageSpeed ? labData(fetcher, config.pageSpeedKey, url, device) : { state: "unavailable", message: "PageSpeed Insights is not configured in this environment." },
  ]);
  return { url, device, checkedAt: new Date().toISOString(), field, lab };
}
