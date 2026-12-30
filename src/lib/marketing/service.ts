import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { env } from "../backend/env";
import { getDeskEvent, listDeskEvents } from "../backend/events";
import { eligibleEmails, listSegments } from "../hq/audience";
import { lane } from "../ticketing/db";
import { emailAddress, messageContent, recipientMap, uuid } from "./core.mjs";

export type Campaign = {
  id: string;
  event_id: string;
  event_slug: string;
  name: string;
  subject: string;
  body: string;
  segment_id: string | null;
  status: "draft" | "scheduled" | "sending" | "complete" | "cancelled" | "blocked";
  revision: number;
  scheduled_at: string | null;
  snapshot_at: string | null;
  lease_id: string | null;
  block_reason: string | null;
};
type TemplateVersion = { version: number; subject: string; body: string };
export type Template = { id: string; name: string; hq_marketing_template_versions: TemplateVersion[] };
type Activity = { action: string; created_at: string };
export type Report = {
  id: string; name: string; event_slug: string; status: Campaign["status"];
  accepted: number; delivered: number; bounced: number; complained: number; failed: number;
  skipped: number; unknown: number; opened: number; clicked: number; unsubscribed: number;
};

const campaignFields = "id,event_id,event_slug,name,subject,body,segment_id,status,revision,scheduled_at,block_reason";
function db() {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Marketing storage unavailable.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function table(suffix: string) {
  return db().from(`hq_marketing_${suffix}`);
}

export async function marketingRpc<T>(operation: string, args: Record<string, unknown> = {}) {
  const { data, error } = await db().rpc(`hq_marketing_${operation}`, args);
  if (error) throw new Error("Marketing storage unavailable.");
  return data as T;
}

function laneConfig(key: string) {
  return env(`MARKETING_${lane() === "production" ? "" : "SANDBOX_"}${key}`);
}

export function marketingConfig() {
  const apiKey = laneConfig("RESEND_API_KEY");
  const from = laneConfig("FROM");
  const senderAddress = laneConfig("POSTAL_ADDRESS");
  const originValue = laneConfig("ORIGIN");
  const origin = /^https:\/\/[a-z0-9.-]+$/i.test(originValue) ? originValue : "";
  const hashSecret = laneConfig("ADDRESS_KEY");
  const webhookSecret = laneConfig("RESEND_WEBHOOK_SECRET");
  const cronSecret = env("CRON_SECRET");
  const mailbox = /^.+ <([^<>]+)>$/.exec(from)?.[1] ?? from;
  const sendConfigured = apiKey.startsWith("re_") && Boolean(emailAddress(mailbox)) && !/[\r\n]/.test(from);
  return {
    apiKey, from, senderAddress, origin, hashSecret, webhookSecret, cronSecret,
    test: sendConfigured && Boolean(origin) && laneConfig("TEST_EMAIL_ENABLED") === "true",
    campaigns: lane() === "production" && sendConfigured && Boolean(origin) && Boolean(senderAddress) &&
      hashSecret.length >= 32 && webhookSecret.startsWith("whsec_") && cronSecret.length >= 16 &&
      laneConfig("CAMPAIGNS_ENABLED") === "true",
  };
}

export async function marketingContext(slug: string) {
  const events = await listDeskEvents();
  return { events, event: slug === "all" ? null : events.find((item) => item.slug === slug), valid: slug === "all" || events.some((item) => item.slug === slug) };
}

export async function campaigns(eventId: string | null): Promise<Campaign[]> {
  let query = table("campaigns").select(campaignFields).eq("environment", lane());
  if (eventId) query = query.eq("event_id", eventId);
  const { data, error } = await query.order("updated_at", { ascending: false }).limit(50);
  if (error) throw new Error("Campaigns unavailable.");
  return data as unknown as Campaign[];
}

export async function campaignById(id: string, eventId: string) {
  const { data, error } = await table("campaigns").select(campaignFields)
    .eq("environment", lane()).eq("id", id).eq("event_id", eventId).maybeSingle();
  if (error) throw new Error("Campaign unavailable.");
  return data as unknown as Campaign | null;
}

export async function templates(): Promise<Template[]> {
  const { data, error } = await table("templates")
    .select("id,name,hq_marketing_template_versions(version,subject,body)").eq("environment", lane())
    .order("created_at", { ascending: false }).limit(50)
    .order("version", { referencedTable: "hq_marketing_template_versions", ascending: false })
    .limit(10, { referencedTable: "hq_marketing_template_versions" });
  if (error) throw new Error("Templates unavailable.");
  return data as Template[];
}

export async function queueControls(eventId: string | null) {
  let activity = table("activity").select("action,created_at").eq("environment", lane());
  activity = eventId ? activity.eq("event_id", eventId) : activity.in("action", ["queue_paused", "queue_resumed"]);
  const [control, history] = await Promise.all([
    table("controls").select("paused,updated_at").eq("environment", lane()).single(),
    activity.order("created_at", { ascending: false }).limit(20),
  ]);
  if (control.error || history.error) throw new Error("Queue controls unavailable.");
  return { paused: Boolean(control.data.paused), history: history.data as Activity[] };
}

export function queueReport(eventId: string | null) {
  return marketingRpc<Report[]>("report", { p_env: lane(), p_event: eventId });
}

export { listSegments };

export async function sendMarketingMailboxLink(input: { email: string; url: string }) {
  const config = marketingConfig();
  const to = emailAddress(input.email);
  if (!config.test || !to) return false;
  const result = await new Resend(config.apiKey).emails.send({
    from: config.from, to: [to], subject: "Verify your Timeless Consortium staff mailbox",
    text: `Open this link to sign in and verify your staff mailbox for marketing tests. It expires shortly.\n\n${input.url}`,
  }, { signal: AbortSignal.timeout(8_000) });
  return Boolean(!result.error && result.data?.id);
}

export async function sendStaffTest(campaign: Campaign, verifiedAddress: string, eventName: string) {
  const config = marketingConfig();
  const to = emailAddress(verifiedAddress);
  if (!config.test || !to) return false;
  const result = await new Resend(config.apiKey).emails.send({
    from: config.from, to: [to], subject: `[Staff test] ${campaign.subject}`,
    ...messageContent(campaign.body, { eventName, unsubscribe: "", senderAddress: config.senderAddress }),
  }, { idempotencyKey: `hq-marketing-test/${randomUUID()}`, signal: AbortSignal.timeout(8_000) });
  return Boolean(!result.error && result.data?.id);
}

type Delivery = {
  id: string; address_key: string; unsubscribe_token: string; attempts: number;
};

async function deliver(campaign: Campaign, delivery: Delivery, address: string | undefined, eventName: string, config: ReturnType<typeof marketingConfig>) {
  const allowed = await marketingRpc<boolean>("prepare", {
    p_campaign: campaign.id, p_lease: campaign.lease_id, p_delivery: delivery.id, p_eligible: Boolean(address),
  });
  if (!allowed || !address) return;
  const unsubscribe = `${config.origin}/api/marketing/unsubscribe/${delivery.unsubscribe_token}`;
  let providerId: string | undefined;
  let rejected = false;
  try {
    const result = await new Resend(config.apiKey).emails.send({
      from: config.from, to: [address], subject: campaign.subject,
      ...messageContent(campaign.body, { eventName, unsubscribe, senderAddress: config.senderAddress }),
      tags: [{ name: "hq_marketing_delivery", value: delivery.id }],
    }, { idempotencyKey: `hq-marketing-delivery/${delivery.id}`, signal: AbortSignal.timeout(8_000) });
    providerId = result.data?.id;
    rejected = delivery.attempts === 0 && result.error?.name === "validation_error";
  } catch {
    // Unknown transport outcome. Keep the durable submission pending and retry
    // with the same provider key; webhook reconciliation may complete it first.
  }
  if (providerId && uuid.test(providerId)) {
    const { error } = await table("deliveries").update({ provider_id: providerId, state: "accepted", accepted_at: new Date().toISOString() })
      .eq("id", delivery.id).eq("campaign_id", campaign.id).in("state", ["submitting", "unknown"]);
    if (error) throw new Error("Delivery confirmation unavailable.");
  } else if (rejected) {
    const { error } = await table("deliveries").update({ state: "failed" })
      .eq("id", delivery.id).eq("campaign_id", campaign.id).eq("state", "submitting");
    if (error) throw new Error("Delivery confirmation unavailable.");
  }
}

export async function drainMarketing() {
  const config = marketingConfig();
  if (!config.campaigns) return false;
  const [campaign] = await marketingRpc<Campaign[]>("claim", { p_env: lane() });
  if (!campaign?.lease_id) return false;
  let blocked: string | null = null;
  let finishedBatch = false;
  try {
    const event = await getDeskEvent(campaign.event_slug);
    if (!event || event.id !== campaign.event_id || !campaign.segment_id ||
      !(await listSegments()).some((segment) => segment.id === campaign.segment_id)) {
      blocked = "scope_unavailable";
      finishedBatch = true;
      return true;
    }
    // The local queue only holds keyed identifiers. CRM is the source of
    // current, explicit opt-in and verified address for every worker invocation.
    const eligible = recipientMap(await eligibleEmails(campaign.segment_id, event.slug), lane(), config.hashSecret);
    if (!campaign.snapshot_at) {
      if (eligible.size > 2000) {
        blocked = "audience_too_large";
        finishedBatch = true;
        return true;
      }
      const snapshotted = await marketingRpc<boolean>("snapshot", {
        p_campaign: campaign.id, p_lease: campaign.lease_id, p_keys: Array.from(eligible.keys()),
      });
      if (!snapshotted) return false;
    }
    const { data, error } = await table("deliveries").select("id,address_key,unsubscribe_token,attempts")
      .eq("campaign_id", campaign.id).in("state", ["pending", "submitting"]).lte("retry_at", new Date().toISOString())
      .order("retry_at").order("id").limit(5);
    if (error) throw new Error("Delivery queue unavailable.");
    for (const delivery of (data ?? []) as Delivery[]) {
      // Re-resolve right before each provider request, including retries. An
      // unavailable CRM aborts processing; it is not an empty eligibility set.
      const current = recipientMap(await eligibleEmails(campaign.segment_id, event.slug), lane(), config.hashSecret);
      await deliver(campaign, delivery, current.get(delivery.address_key), event.name, config);
    }
    finishedBatch = true;
    return true;
  } finally {
    // On infrastructure errors let the lease expire before a later retry.
    if (finishedBatch) await marketingRpc("finish", { p_campaign: campaign.id, p_lease: campaign.lease_id, p_block: blocked });
  }
}
