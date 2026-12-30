import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "../backend/env";
import { listDeskEvents } from "../backend/events";
import { eventSelection } from "../hq/navigation.mjs";
import { BUILTIN_EVENT, dateContext } from "./model.mjs";

type Lane = "local" | "preview";
type Result<T> = { state: "ready"; data: T } | { state: "disabled" | "unavailable" | "unsupported"; message: string };
type Ready = { lane: Lane; client: SupabaseClient };
let connection: { key: string; client: SupabaseClient } | undefined;

export function analyticsBackend({ requireCollection = true }: { requireCollection?: boolean } = {}): Result<Ready> {
  const vercel = env("VERCEL") === "1";
  const where = env("VERCEL_ENV");
  if ((vercel && where !== "preview") || (where && where !== "preview" && where !== "development")) {
    return { state: "disabled", message: "Visitor analytics is available only in local development and protected Preview." };
  }
  if (requireCollection && env("VISITOR_ANALYTICS_ENABLED") !== "1") {
    return { state: "disabled", message: "Visitor analytics is off. Enable VISITOR_ANALYTICS_ENABLED in the isolated Preview environment after its migration is applied." };
  }
  const url = env("SUPABASE_URL");
  const secret = env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !secret || (!vercel && !/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/.test(url))) {
    return { state: "disabled", message: "The analytics database is not configured for this environment. Local collection requires loopback Supabase; protected Preview requires a dedicated Preview database." };
  }
  const key = `${url}\0${secret}`;
  if (connection?.key !== key) {
    connection = { key, client: createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } }) };
  }
  return { state: "ready", data: { lane: vercel ? "preview" : "local", client: connection.client } };
}

export type AnalyticsContext = {
  event: string;
  occasion: { id: string; name: string; builtin: boolean } | null;
  events: { slug: string; name: string }[];
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
};

export async function resolveAnalyticsContext(url: URL): Promise<AnalyticsContext | { error: string }> {
  const dates = dateContext(url.searchParams);
  if (dates.error || !dates.from) return { error: dates.error ?? "Choose a reporting date range." };
  const registry = await listDeskEvents();
  const event = eventSelection(url, registry);
  if (!event || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(event)) return { error: "Select an event from the HQ event registry." };
  const occasion = event === "all" ? null : registry.find((item) => item.slug === event) ?? null;
  if (!occasion && event !== "all") return { error: "That event is not in the HQ event registry." };
  return {
    event, occasion, events: registry.filter((item) => item.slug !== "all").map(({ slug, name }) => ({ slug, name })),
    from: dates.from, to: dates.to, previousFrom: dates.previousFrom, previousTo: dates.previousTo,
  };
}

export type Dimension = "day" | "page" | "landing" | "channel" | "referrer" | "source" | "medium" | "campaign" | "country" | "region";
export type VisitorRow = { dimension: Dimension; label: string; views: number; sessions: number; active_seconds: number };
export type VisitorTotals = {
  views: number; sessions: number; active_seconds: number; ticket_sessions: number;
  unique_visitors: number; identified_sessions: number; returning_visitors: number; active_sessions: number;
  first_observed: string | null; last_observed: string | null;
  rows: VisitorRow[];
};
export const operationLabels = {
  launch_signups: "Launch notification signups",
  admission_waitlist: "Sold-out admission waitlist entries",
  reservation_requests: "Ticket reservation requests recorded",
  purchases: "Confirmed online purchase orders",
  paid_tickets: "Online tickets purchased (before refunds)",
  gross_cents: "Online gross recorded (tax included)",
  recorded_tax_cents: "Included tax recorded on online orders",
  recorded_fees_cents: "Processing fees recorded on online orders",
  refunds_cents: "Completed online refunds (by last update)",
  vendors: "Vendor applications",
  vendors_confirmed: "Applications now confirmed",
  partners: "Partner inquiries",
  partners_confirmed: "Inquiries now confirmed",
  legacy_manual_tickets: "Legacy/manual paid tickets",
  legacy_manual_cents: "Legacy/manual recorded sales",
  legacy_square_tickets: "Legacy Square paid tickets",
  legacy_square_cents: "Legacy Square recorded sales",
} as const;
export type Operation = keyof typeof operationLabels;
type Operations = Record<Operation, number> & { launch_by_month: { month: string; signups: number }[] };
type Periods<T> = { current: T; previous: T };
export type AnalyticsReport = {
  context: AnalyticsContext;
  lane: Lane | null;
  visitors: Result<Periods<VisitorTotals>>;
  operations: Result<Periods<Operations>>;
};

async function periods<T>(
  client: SupabaseClient, procedure: string, context: AnalyticsContext, args: Record<string, unknown> = {},
): Promise<Result<Periods<T>>> {
  try {
    const [current, previous] = await Promise.all([
      client.rpc(procedure, { ...args, p_from: context.from, p_to: context.to }),
      client.rpc(procedure, { ...args, p_from: context.previousFrom, p_to: context.previousTo }),
    ]);
    if (current.error || previous.error || !current.data || !previous.data) {
      return { state: "unavailable", message: "Reporting data is unavailable. Verify the visitor intelligence migration and the server-side Preview database connection." };
    }
    return { state: "ready", data: { current: current.data as T, previous: previous.data as T } };
  } catch {
    return { state: "unavailable", message: "The reporting database could not be reached." };
  }
}

export async function loadAnalyticsReport(context: AnalyticsContext, options: { operations?: boolean } = {}): Promise<AnalyticsReport> {
  const backend = analyticsBackend();
  const operationalBackend = options.operations ? analyticsBackend({ requireCollection: false }) : null;
  const builtin = context.event === BUILTIN_EVENT && context.occasion?.builtin;
  const [visitors, operations] = await Promise.all([
    backend.state !== "ready" ? backend : context.occasion && !builtin
      ? { state: "unsupported" as const, message: "This event has no instrumented public page. Sitewide traffic is available under All events." }
      : periods<VisitorTotals>(backend.data.client, "tc_visitor_identified_report", context, { p_lane: backend.data.lane, p_event: context.occasion?.id ?? null }),
    operationalBackend && (builtin || context.event === "all")
      ? operationalBackend.state !== "ready" ? operationalBackend : periods<Operations>(operationalBackend.data.client, "tc_visitor_operations", context)
      : { state: "unsupported" as const, message: "No operational source is bound to this event." },
  ]);
  const lane = backend.state === "ready" ? backend.data.lane : operationalBackend?.state === "ready" ? operationalBackend.data.lane : null;
  return { context, lane, visitors, operations };
}
