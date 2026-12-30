export const reverieSlug = "reverie-and-ember";

const page = (href, label, ownerOnly = false) => ({ href, label, ownerOnly });

export const departments = [
  {
    label: "Business Intelligence", mark: "01", pages: [
      page("/staff", "Executive Overview"),
      page("/staff/analytics", "Visitor Intelligence"),
      page("/staff/analytics/pages", "Page Performance"),
      page("/staff/analytics/geography", "Geographic Intelligence"),
      page("/staff/analytics/acquisition", "Traffic Acquisition"),
      page("/staff/analytics/conversions", "Conversion Funnels"),
      page("/staff/analytics/reports", "Historical Reports"),
    ],
  },
  {
    label: "Ticketing & Audience Management", mark: "02", pages: [
      page("/staff/tickets", "Ticketing Overview"),
      page("/staff/tickets/inventory", "Pricing and Inventory"),
      page("/staff/tickets/orders", "Orders and Payments"),
      page("/staff/tickets/attendees", "Guest Directory"),
      page("/staff/tickets/check-in", "Guest Check-In"),
      page("/staff/tickets/refunds", "Refunds"),
      page("/staff/audience", "Customer Directory"),
      page("/staff/audience/waitlist", "Waitlist"),
      page("/staff/audience/segments", "Audience Segments"),
    ],
  },
  {
    label: "Marketing & Communications", mark: "03", pages: [
      page("/staff/marketing", "Campaign Overview"),
      page("/staff/marketing/campaigns", "Campaigns"),
      page("/staff/marketing/email", "Email Campaigns"),
      page("/staff/marketing/sms", "SMS Campaigns"),
      page("/staff/audience/segments", "Audience Segments"),
      page("/staff/marketing/automations", "Automations"),
      page("/staff/marketing/templates", "Email Templates"),
      page("/staff/marketing/reports", "Campaign Reports"),
    ],
  },
  {
    label: "SEO & Search Intelligence", mark: "04", pages: [
      page("/staff/seo", "Search Intelligence Overview"),
      page("/staff/seo/search", "Search Performance"),
      page("/staff/seo/content", "Page SEO"),
      page("/staff/seo/keywords", "Keywords and Search Topics"),
      page("/staff/seo/structured-data", "Structured Data"),
      page("/staff/seo/sitemaps", "Sitemaps"),
      page("/staff/seo/indexing", "Indexing"),
      page("/staff/seo/redirects", "Redirects"),
      page("/staff/seo/crawlers", "Crawler Management"),
      page("/staff/seo/ai-visibility", "AI Visibility"),
      page("/staff/seo/audits", "Technical Audits"),
      page("/staff/seo/performance", "Performance"),
      page("/staff/seo/integrations", "Search Integrations"),
    ],
  },
  {
    label: "Settings, Security & Privacy", mark: "05", pages: [
      page("/staff/settings", "Organization Settings"),
      page("/staff/settings/events", "Events"),
      page("/staff/settings/integrations", "Platform Integrations"),
      page("/staff/settings/team", "Team", true),
      page("/staff/settings/permissions", "Staff Permissions"),
      page("/staff/privacy", "Privacy Requests"),
      page("/staff/privacy/consent", "Consent and Preferences"),
      page("/staff/privacy/retention", "Data Retention"),
      page("/staff/audit", "Audit Log", true),
    ],
  },
];

export function activeDepartment(path) {
  if (/^\/staff\/(?:tickets|audience|subscribers)(?:\/|$)/.test(path)) return "02";
  if (/^\/staff\/marketing(?:\/|$)/.test(path)) return "03";
  if (/^\/staff\/seo(?:\/|$)/.test(path)) return "04";
  if (/^\/staff\/(?:settings|privacy|audit|events|vendors|partners|team|account)(?:\/|$)/.test(path)) return "05";
  return "01";
}

export function dateFiltersApply(path) {
  return path === "/staff" || /^\/staff\/analytics(?:\/|$)/.test(path);
}

export function dayString(input) {
  if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return "";
  const parsed = new Date(`${input}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === input ? input : "";
}

export function eventSelection(url, events) {
  const requested = url.searchParams.get("event") ?? url.pathname.match(/^\/staff\/events\/([^/]+)/)?.[1] ?? "all";
  return requested === "all" || events.some((item) => item.slug === requested) ? requested : null;
}

export function scopedHref(path, filters) {
  const params = new URLSearchParams();
  if (filters.event && filters.event !== "all") params.set("event", filters.event);
  if (dateFiltersApply(path)) {
    if (dayString(filters.from)) params.set("from", filters.from);
    if (dayString(filters.to)) params.set("to", filters.to);
  }
  return params.size ? `${path}?${params}` : path;
}

export function hqReturnPath(value) {
  if (typeof value !== "string" || value.length > 500 || !/^\/staff(?:\/|\?|$)/.test(value)) return "/staff";
  const [path, query] = value.split("?", 2);
  if (path !== "/staff" &&
    !departments.some((department) => department.pages.some((entry) => entry.href === path)) &&
    !/^\/staff\/(?:events(?:\/[a-z0-9-]+(?:\/[a-z-]+)?)?|vendors(?:\/[a-z0-9-]+)?|partners|team|account|subscribers|analytics\/visitors)$/.test(path)) {
    return "/staff";
  }
  const params = new URLSearchParams(query);
  const event = params.get("event");
  return scopedHref(path, {
    event: event && /^[a-z0-9][a-z0-9-]{0,59}$/.test(event) ? event : "",
    from: params.get("from"),
    to: params.get("to"),
  });
}
