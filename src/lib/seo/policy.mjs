export const SITE_ORIGIN = "https://www.timelessconsortium.com";
export const EVENT_SLUG = "reverie-and-ember";
export const NOINDEX = "noindex, nofollow";
export const SITEMAP_PATH = "/sitemap-index.xml";

/** Explicit, canonical public landing pages. Checkout, order, staff and preview URLs are never sources. */
export const PUBLIC_PAGES = [
  { path: "/", label: "Home", event: null },
  { path: "/about", label: "About", event: null },
  { path: "/discover/namibia-editorial", label: "Namibia Editorial", event: null },
  { path: "/reverie-and-ember", label: "Reverie & Ember", event: EVENT_SLUG },
  { path: "/faq", label: "FAQ", event: EVENT_SLUG },
  { path: "/vendor-hub", label: "The Makers", event: EVENT_SLUG },
  { path: "/vendor-hub/request", label: "Apply to Exhibit", event: EVENT_SLUG },
  { path: "/partner-with-us", label: "Partner With Us", event: EVENT_SLUG },
];

export const PUBLIC_REDIRECTS = [
  { path: "/the-evening", destination: "/reverie-and-ember#itinerary", event: EVENT_SLUG },
];

export const CRAWL_DISALLOWS = ["/staff", "/api/", "/tickets/checkout", "/tickets/order/"];

export function canonicalUrl(path) {
  if (typeof path !== "string" || !path.startsWith("/") || /^\/[/\\]/.test(path)) {
    throw new TypeError("Canonical URL requires a local path");
  }
  const url = new URL(path, SITE_ORIGIN);
  if (url.origin !== SITE_ORIGIN) throw new TypeError("Canonical URL must use the public origin");
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.href;
}

export function isPublicSitemapUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === SITE_ORIGIN && !url.username && !url.password && !url.search && !url.hash &&
      PUBLIC_PAGES.some(({ path }) => path === url.pathname);
  } catch {
    return false;
  }
}

export function pageMetadata({ path, title, description, robots, nonProduction = false, image, imageAlt }) {
  const canonical = canonicalUrl(path);
  const pathname = new URL(canonical).pathname;
  const forceNoindex = nonProduction || pathname === "/404" || CRAWL_DISALLOWS.some((prefix) =>
    prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
  const imageUrl = canonicalUrl(image);
  return { title, description, canonical, robots: forceNoindex ? NOINDEX : robots, image: imageUrl, imageAlt };
}

export function scopedPages(scope) {
  return scope === "all" ? PUBLIC_PAGES : PUBLIC_PAGES.filter((page) => page.event === scope);
}
