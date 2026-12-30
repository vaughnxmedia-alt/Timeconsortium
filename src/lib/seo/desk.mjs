export const SEO_SECTIONS = {
  overview: { title: "Search Intelligence Overview", intro: "Review public search health, technical findings and measurement coverage." },
  search: { title: "Search Performance", intro: "Read finalized Google Search Console web search performance for the approved landing pages." },
  content: { title: "Page SEO", intro: "Review the configured titles and descriptions, then compare them with the live page." },
  keywords: { title: "Keywords and Search Topics", intro: "Use observed Search Console queries to understand what led people to approved pages." },
  "structured-data": { title: "Structured Data", intro: "Check machine-readable event facts and offers emitted on the canonical event page." },
  sitemaps: { title: "Sitemaps", intro: "Verify which public landing pages are discoverable in the submitted sitemap." },
  indexing: { title: "Indexing", intro: "Use Google URL Inspection to see what is known to Google's index." },
  redirects: { title: "Redirects", intro: "Compare documented legacy routes with live HTTP status and destination." },
  crawlers: { title: "Crawler Management", intro: "Review public robots directives and how they differ from authentication and indexing directives." },
  "ai-visibility": { title: "AI Visibility", intro: "Find attributable AI citations in provider reporting and review how clearly public pages explain the event." },
  audits: { title: "Technical Audits", intro: "Run repeatable checks on approved public URLs and use the findings to prioritize fixes." },
  performance: { title: "Performance", intro: "Compare real-user Chrome UX Report data with a separate Lighthouse test." },
  integrations: { title: "Search Integrations", intro: "Review server configuration and verify read access through provider requests." },
};

export function seoSection(slug) {
  if (!slug) return "overview";
  return slug !== "overview" && Object.hasOwn(SEO_SECTIONS, slug) ? slug : null;
}

export const AUDIT_SECTIONS = [
  "overview", "content", "structured-data", "sitemaps", "redirects", "crawlers", "ai-visibility", "audits",
];

export function auditCounts(report) {
  return {
    action: report.findings.filter((item) => item.severity === "action").length,
    review: report.findings.filter((item) => item.severity === "review").length,
  };
}
