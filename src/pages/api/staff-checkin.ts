export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../lib/backend/staff";
import { reverieSlug } from "../../lib/hq/navigation.mjs";
import { lane, rpc } from "../../lib/ticketing/db";
import { guarded, json, readJson } from "../../lib/ticketing/http";

export const POST: APIRoute = guarded(async ({ request, cookies, url }) => {
  const member = await isStaff(cookies);
  if (!member || !member.passwordSet) return json({ ok: false, message: "Please sign in again." }, 401);
  if ((url.searchParams.get("event") ?? reverieSlug) !== reverieSlug) {
    return json({ ok: false, message: "Check-in is not available for this event." }, 404);
  }
  const body = await readJson(request);
  const code = String(body?.code ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!/^(RE|TEST)[0-9A-F]{20}$/.test(code)) return json({ ok: true, result: "invalid" });
  const result = await rpc<Record<string, unknown>>("check_in", { p_env: lane(), p_code: code, p_actor: member.email });
  return json({ ok: true, ...result });
});
