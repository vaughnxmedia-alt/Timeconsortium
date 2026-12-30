export const prerender = false;

import type { APIRoute } from "astro";
import { databaseConfigured, lane, loadState, rpc } from "../../../lib/ticketing/db";
import { drainEmails } from "../../../lib/ticketing/email";
import { guarded, json } from "../../../lib/ticketing/http";
import { cronAuthorized, reconcileAll } from "../../../lib/ticketing/service";

// Daily job: settles uncertain payments, retries email, and queues reminders
// one week and one day before the event.
export const GET: APIRoute = guarded(async ({ request }) => {
  if (!cronAuthorized(request.headers.get("authorization"))) return json({ ok: false }, 401);
  if (!databaseConfigured()) return json({ ok: true, skipped: true });
  const state = await loadState();
  if (!state) return json({ ok: true, skipped: true });
  if (lane() === "production" && state.settings.arrival_instructions) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const campaign = today === "2027-03-13" ? "week-before" : today === "2027-03-19" ? "day-before" : "";
    if (campaign) await rpc("queue_reminders", { p_env: lane(), p_campaign: campaign, p_message: "", p_actor: "schedule" });
  }
  const started = Date.now();
  let sent = await reconcileAll();
  if (sent >= 25) sent += await drainEmails(Math.max(0, 240_000 - (Date.now() - started)));
  return json({ ok: true, sent });
});
