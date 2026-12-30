import { createClient } from "@supabase/supabase-js";
import { env } from "../backend/env";
import { listDeskEvents } from "../backend/events";
import { lane, readConfig } from "../ticketing/db";

export type AudienceSegment = { id: string; name: string; description: string };
export type Membership = {
  source: string;
  detail: string;
  created_at: string;
  quantity: number | null;
  attended: boolean;
};
export type AudienceRecord = {
  id: string;
  name: string;
  email: string;
  phone: string;
  identity: "verified" | "linked" | "unresolved";
  latest: string;
  memberships: Membership[];
  email_eligible: boolean;
};
export type AudienceWaitlistRecord = {
  id: string;
  name: string;
  email: string;
  admission: "" | "ga" | "vip";
  quantity: number | null;
  created_at: string;
  source: "launch_waitlist" | "admission_waitlist";
};
type Page<T> = { total: number; rows: T[] };

export const audienceSources: Record<string, string> = {
  online_order: "Online order",
  legacy_order: "Legacy order",
  admission_waitlist: "Admission waitlist",
  launch_waitlist: "Launch notifications",
  ticket_pass: "Independently linked pass",
};
export const audienceIdentities: Record<AudienceRecord["identity"], string> = {
  verified: "Verified contact point",
  linked: "Evidence-linked contact",
  unresolved: "Unresolved source record",
};
const pageSize = 50;
export const audienceExportLimit = 5000;

function db() {
  const url = readConfig("SUPABASE_URL");
  const key = readConfig("SUPABASE_SECRET_KEY") || readConfig("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Audience database is not configured.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function rpc<T>(name: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(name, { p_env: lane(), ...args });
  if (error || data == null) throw new Error("Audience data is unavailable.");
  return data as T;
}

/** Call only from an authenticated staff page or authorized server job. */
export async function listSegments(): Promise<AudienceSegment[]> {
  const { data, error } = await db().from("hq_audience_segments").select("id, name, description").order("name");
  if (error || !data) throw new Error("Audience segments are unavailable.");
  return data;
}

/** Resolve on demand before delivery; unavailable consent storage must abort the send. */
export async function eligibleEmails(segmentId: string, eventSlug: string): Promise<string[]> {
  const event = eventSlug === "all" ? "all" : (await listDeskEvents()).find((item) => item.slug === eventSlug)?.slug;
  if (!event) return [];
  const candidates = await rpc<string[]>("hq_eligible_emails", { p_segment: segmentId, p_event: event });
  return unsuppressed(candidates);
}

async function unsuppressed(addresses: string[]): Promise<string[]> {
  if (!addresses.length) return [];
  const environment = lane();
  const key = env(environment === "production" ? "MARKETING_ADDRESS_KEY" : "MARKETING_SANDBOX_ADDRESS_KEY");
  const configured = key.length >= 32;
  const { recipientMap } = await import("../marketing/core.mjs");
  const candidates: Map<string, string> = recipientMap(addresses, environment, configured ? key : "unconfigured");
  const retained = await rpc<string[]>("hq_audience_unsuppressed", {
    p_keys: [...candidates.keys()],
    p_key_configured: configured,
  });
  return retained.flatMap((id) => candidates.get(id) ?? []).sort();
}

export function audienceFilters(url: URL) {
  const params = url.searchParams;
  const source = params.get("source") ?? "";
  const identity = params.get("identity") ?? "";
  const page = params.get("page") ?? "";
  return {
    query: (params.get("q") ?? "").trim().slice(0, 100),
    source: Object.hasOwn(audienceSources, source) ? source : "",
    identity: Object.hasOwn(audienceIdentities, identity) ? identity : "",
    waitlist: ["launch_waitlist", "admission_waitlist", "ga", "vip"].includes(source) ? source : "",
    page: /^[1-9]\d{0,6}$/.test(page) ? Number(page) : 1,
  };
}

type Filters = ReturnType<typeof audienceFilters>;
type DirectoryFilters = Pick<Filters, "query" | "source" | "identity" | "page">;
type WaitlistFilters = Pick<Filters, "query" | "waitlist" | "page">;

export function audienceHref(path: string, event: string, filters: DirectoryFilters) {
  const params = new URLSearchParams({ event });
  if (filters.query) params.set("q", filters.query);
  if (filters.source) params.set("source", filters.source);
  if (filters.identity) params.set("identity", filters.identity);
  if (filters.page > 1) params.set("page", String(filters.page));
  return `${path}?${params}`;
}

export async function listAudience(event: string, filters: DirectoryFilters, { exporting = false } = {}): Promise<Page<AudienceRecord>> {
  const data = await rpc<Page<Omit<AudienceRecord, "email_eligible"> & { opted_in: string[] }>>("hq_audience_directory", {
    p_event: event,
    p_query: filters.query,
    p_source: filters.source,
    p_identity: filters.identity,
    p_limit: exporting ? audienceExportLimit : pageSize,
    p_offset: exporting ? 0 : (filters.page - 1) * pageSize,
  });
  const eligible = new Set(await unsuppressed(data.rows.flatMap((row) => row.opted_in)));
  return { total: data.total, rows: data.rows.map(({ opted_in, ...row }) => ({
    ...row, email_eligible: opted_in.some((email) => eligible.has(email)),
  })) };
}

export function listAudienceWaitlist(event: string, filters: WaitlistFilters) {
  return rpc<Page<AudienceWaitlistRecord>>("hq_audience_waitlist", {
    p_event: event,
    p_query: filters.query,
    p_source: filters.waitlist,
    p_limit: pageSize,
    p_offset: (filters.page - 1) * pageSize,
  });
}

export function hasNextAudiencePage(total: number, page: number) {
  return total > pageSize * page;
}

export async function auditAudienceExport(actorId: string, eventSlug: string, rowCount: number) {
  const { error } = await db().from("hq_audience_export_audit").insert({
    environment: lane(), actor_id: actorId, event_slug: eventSlug, row_count: rowCount,
  });
  if (error) throw new Error("Audience export could not be recorded.");
}
