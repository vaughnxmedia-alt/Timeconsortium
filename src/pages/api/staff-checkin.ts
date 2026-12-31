export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../lib/backend/staff";
import { lookupScanSession, noteScanResult } from "../../lib/hq/checkin-scan";
import { reverieSlug } from "../../lib/hq/navigation.mjs";
import { lane, rpc } from "../../lib/ticketing/db";
import { guarded, json, readJson } from "../../lib/ticketing/http";

export const POST: APIRoute = guarded(async ({ request, cookies, url }) => {
  if ((url.searchParams.get("event") ?? reverieSlug) !== reverieSlug) {
    return json({ ok: false, message: "Check-in is not available for this event." }, 404);
  }
  const body = await readJson(request);
  const token = String(body?.token ?? "");
  const member = await isStaff(cookies);
  const scan = token ? await lookupScanSession(token).catch(() => null) : null;
  if ((!member || !member.passwordSet) && !scan) return json({ ok: false, message: "Please sign in again." }, 401);
  const code = String(body?.code ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!/^(RE|TEST)[0-9A-F]{20}$/.test(code)) return json({ ok: true, result: "invalid" });
  const actor = member?.email || scan?.actor || "scanner";
  const result = await rpc<Record<string, unknown>>("check_in", { p_env: lane(), p_code: code, p_actor: actor });
  if (scan) await noteScanResult(token, { ok: true, code, ...result }).catch(() => false);
  return json({ ok: true, ...result });
});
