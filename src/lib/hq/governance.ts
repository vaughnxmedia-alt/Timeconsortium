import { createClient } from "@supabase/supabase-js";
import { env } from "../backend/env";
import { getDeskEvent } from "../backend/events";
import { lane } from "../ticketing/db";

export const privacyKinds = ["access", "correction", "deletion", "opt_out", "other"] as const;
export const retentionDatasets = ["analytics", "marketing", "privacy_requests", "financial"] as const;
export type PrivacyRequest = { id: string; contact_email: string; kind: string; status: string; created_at: string };
export type RetentionPolicy = { dataset: string; retention_days: number; updated_by: string; updated_at: string };
export type AuditEntry = { action: string; actor: string; target: string; created_at: string; event_slug: string | null };

export function governanceDb() {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  return url && key ? createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(6000) }) },
  }) : null;
}

export async function platformDatabaseStatus() {
  const db = governanceDb();
  if (!db) return "Not configured";
  try {
    const { error } = await db.from("staff_events").select("id").limit(1);
    return error ? "Configured · read check failed" : "Connected · event registry readable";
  } catch {
    return "Configured · read check failed";
  }
}

export async function privacyRequests(): Promise<PrivacyRequest[] | null> {
  const db = governanceDb();
  if (!db) return null;
  const { data, error } = await db.from("hq_privacy_requests").select("id,contact_email,kind,status,created_at")
    .eq("environment", lane()).order("created_at", { ascending: false }).limit(200);
  return error ? null : data;
}

export async function retentionPolicies(): Promise<RetentionPolicy[] | null> {
  const db = governanceDb();
  if (!db) return null;
  const { data, error } = await db.from("hq_retention_policies").select("dataset,retention_days,updated_by,updated_at")
    .eq("environment", lane()).order("dataset");
  return error ? null : data;
}

export async function auditEntries(scope: string | null, limit = 100): Promise<AuditEntry[] | null> {
  const db = governanceDb();
  if (!db || !scope) return null;
  const hq = db.from("hq_audit_log").select("action,actor,target,created_at,event_slug").eq("environment", lane());
  if (scope !== "all") hq.eq("event_slug", scope);
  const ticketing = scope === "all" || scope === "reverie-and-ember"
    ? db.from("ticketing_audit").select("action,actor,target,created_at").eq("environment", lane())
      .order("created_at", { ascending: false }).limit(limit)
    : Promise.resolve({ data: [], error: null });
  const event = scope === "all" ? null : await getDeskEvent(scope);
  const marketing = db.from("hq_marketing_activity").select("action,actor_id,record_id,created_at,event_id").eq("environment", lane());
  const audience = db.from("hq_audience_export_audit").select("actor_id,event_slug,row_count,created_at").eq("environment", lane());
  if (event) {
    marketing.eq("event_id", event.id);
    audience.eq("event_slug", event.slug);
  }
  const [updates, ticket, communications, exports] = await Promise.all([
    hq.order("created_at", { ascending: false }).limit(limit), ticketing,
    marketing.order("created_at", { ascending: false }).limit(limit),
    audience.order("created_at", { ascending: false }).limit(limit),
  ]);
  if (updates.error || ticket.error || communications.error || exports.error) return null;
  return [
    ...(updates.data ?? []),
    ...(ticket.data ?? []).map((entry) => ({ ...entry, event_slug: "reverie-and-ember" })),
    ...(communications.data ?? []).map((entry) => ({
      action: `marketing.${entry.action}`, actor: entry.actor_id, target: entry.record_id ?? "",
      created_at: entry.created_at, event_slug: event?.slug ?? entry.event_id ?? null,
    })),
    ...(exports.data ?? []).map((entry) => ({
      action: "audience.export", actor: entry.actor_id, target: `${entry.row_count} rows`,
      created_at: entry.created_at, event_slug: entry.event_slug,
    })),
  ].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

export async function recordHqAudit(entry: Pick<AuditEntry, "actor" | "action" | "target" | "event_slug">) {
  const db = governanceDb();
  if (!db) return false;
  const { error } = await db.from("hq_audit_log").insert({ ...entry, environment: lane() });
  return !error;
}

export async function governanceChange(form: FormData, actor: string) {
  const field = (name: string) => String(form.get(name) ?? "").trim();
  const action = field("intent");
  const target = field("target");
  const value = field("value");
  const expected = field("expected");
  if (action === "privacy.received") {
    if (!privacyKinds.some((kind) => kind === target) || value.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "invalid";
  } else if (action === "privacy.update") {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target) ||
      !(expected === "received" && ["verified", "declined"].includes(value) ||
        expected === "verified" && ["completed", "declined"].includes(value))) return "invalid";
  } else if (action === "retention.update") {
    if (!retentionDatasets.some((dataset) => dataset === target) || !/^\d{2,4}$/.test(value) || +value < 30 || +value > 3650) return "invalid";
  } else {
    return "invalid";
  }
  const db = governanceDb();
  if (!db) return "unavailable";
  const { data, error } = await db.rpc("hq_governance_change", {
    p_env: lane(), p_actor: actor, p_action: action, p_target: target, p_value: value, p_expected: expected || null,
  });
  return error ? "unavailable" : data ? "saved" : "conflict";
}
