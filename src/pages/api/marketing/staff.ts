import type { APIRoute } from "astro";
import { getDeskEvent } from "../../../lib/backend/events";
import { isStaff, requestStaffSignIn, verifiedStaffEmail } from "../../../lib/backend/staff";
import { lane } from "../../../lib/ticketing/db";
import { utcSchedule, uuid } from "../../../lib/marketing/core.mjs";
import {
  campaignById, listSegments, marketingConfig, marketingRpc, sendMarketingMailboxLink, sendStaffTest,
} from "../../../lib/marketing/service";

export const prerender = false;

const sections = new Set(["campaigns", "email", "templates", "automations"]);
const ownerOnly = new Set(["schedule", "cancel", "pause", "resume"]);
const noCache = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
function denied(status: number) {
  return new Response(null, { status, headers: noCache });
}

export const POST: APIRoute = async ({ request, url, cookies }) => {
  if (request.headers.get("origin") !== url.origin) return denied(403);
  const member = await isStaff(cookies);
  if (!member?.passwordSet) return denied(401);
  if (Number(request.headers.get("content-length")) > 100_000) return denied(413);
  const form = await request.formData().catch(() => null);
  if (!form) return denied(400);
  const value = (key: string) => {
    const raw = form.get(key);
    return typeof raw === "string" ? raw.replace(/\r\n/g, "\n").trim() : "";
  };
  const intent = value("intent");
  if (ownerOnly.has(intent) && member.role !== "owner") return denied(403);
  const section = sections.has(value("section")) ? value("section") : "campaigns";
  const slugInput = value("event");
  const slug = /^[a-z0-9][a-z0-9-]{0,59}$/.test(slugInput) ? slugInput : "all";
  const id = value("id");
  const revision = Number(value("revision"));
  const version = Number(value("version"));
  const name = value("name");
  const subject = value("subject");
  const body = value("body");
  const hasCopy = subject.length > 0 && subject.length <= 150 && !/[\u0000-\u001f\u007f]/.test(subject) &&
    body.length > 0 && body.length <= 12000 && !body.includes("\0");
  const hasName = name.length > 0 && name.length <= 100 && !/[\u0000-\u001f\u007f]/.test(name);
  const common = { p_env: lane(), p_actor: member.id };
  const go = (notice: string) => {
    const params = new URLSearchParams({ event: slug, notice });
    return new Response(null, { status: 303, headers: { ...noCache, Location: `/staff/marketing/${section}?${params}` } });
  };
  try {
    if (intent === "pause" || intent === "resume") {
      await marketingRpc("control", { ...common, p_paused: intent === "pause" });
      return go(intent === "pause" ? "paused" : "resumed");
    }
    if (intent === "template") {
      if ((!id && !hasName) || (id && (!uuid.test(id) || !Number.isSafeInteger(version) || version < 1)) || !hasCopy) return go("invalid");
      const saved = await marketingRpc("template_save", {
        ...common, p_id: id || null, p_version: id ? version : null, p_name: name || null, p_subject: subject, p_body: body,
      });
      return go(saved ? "template_saved" : "stale");
    }
    if (intent === "verify") {
      const config = marketingConfig();
      if (!config.test) return go("disabled");
      if (await verifiedStaffEmail(cookies, member)) return go("mailbox_verified");
      if (!(await marketingRpc("test_allow", { ...common, p_campaign: null }))) return go("rate");
      await requestStaffSignIn(member.email, config.origin, sendMarketingMailboxLink);
      return go("verification_requested");
    }
    if (!["save", "schedule", "cancel", "test"].includes(intent)) return denied(400);
    const event = slug !== "all" ? await getDeskEvent(slug) : null;
    if (!event) return go("choose_event");
    if ((id && !uuid.test(id)) || (intent !== "save" && !id) ||
      (id && (!Number.isSafeInteger(revision) || revision < 1))) return go("invalid");
    const current = id ? await campaignById(id, event.id) : null;
    if (id && (!current || current.revision !== revision || current.event_slug !== event.slug)) return go("stale");
    if (intent === "test" && current) {
      if (!marketingConfig().test) return go("disabled");
      const recipient = await verifiedStaffEmail(cookies, member);
      if (!recipient) return go("verify_mailbox");
      if (!(await marketingRpc("test_allow", { ...common, p_campaign: current.id }))) return go("rate");
      return go(await sendStaffTest(current, recipient, event.name) ? "test_sent" : "test_failed");
    }
    let segment = current?.segment_id ?? null;
    let schedule: string | null = null;
    if (intent === "save") {
      if (!hasName || !hasCopy) return go("invalid");
      segment = value("segment") || null;
      if (segment && segment !== current?.segment_id &&
        (segment.length > 160 || !(await listSegments()).some((choice) => choice.id === segment))) return go("segment");
    }
    if (intent === "schedule") {
      if (!marketingConfig().campaigns) return go("disabled");
      schedule = utcSchedule(value("scheduled_at"));
      if (!schedule) return go("schedule_time");
      if (!segment || !(await listSegments()).some((choice) => choice.id === segment)) return go("segment");
    }
    const changed = await marketingRpc("campaign_change", {
      ...common, p_event: event.id, p_slug: event.slug, p_id: id || null, p_intent: intent, p_revision: id ? revision : null,
      p_name: name || null, p_subject: subject || null, p_body: body || null, p_segment: segment, p_schedule: schedule,
    });
    return go(changed ? ({ save: "saved", schedule: "scheduled", cancel: "cancelled" }[intent] ?? "saved") : "stale");
  } catch {
    return go(intent === "test" ? "test_failed" : "unavailable");
  }
};
