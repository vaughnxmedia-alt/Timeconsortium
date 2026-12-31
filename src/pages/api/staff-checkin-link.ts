import type { APIRoute } from "astro";
import { isStaff } from "../../lib/backend/staff";
import { openScanSession, scanSessionStatus } from "../../lib/hq/checkin-scan";
import { reverieSlug } from "../../lib/hq/navigation.mjs";
import { guarded, json, readJson } from "../../lib/ticketing/http";

export const prerender = false;

export const GET: APIRoute = guarded(async ({ cookies, url }) => {
  const member = await isStaff(cookies);
  if (!member?.passwordSet) return json({ ok: false, message: "Please sign in again." }, 401);
  if ((url.searchParams.get("event") ?? reverieSlug) !== reverieSlug) {
    return json({ ok: false, message: "Check-in is not available for this event." }, 404);
  }
  const status = await scanSessionStatus(url.searchParams.get("id") ?? "");
  return status ? json({ ok: true, ...status }) : json({ ok: false, message: "That scanner link has expired." }, 404);
});

export const POST: APIRoute = guarded(async ({ request, cookies, url }) => {
  const member = await isStaff(cookies);
  if (!member?.passwordSet) return json({ ok: false, message: "Please sign in again." }, 401);
  if ((url.searchParams.get("event") ?? reverieSlug) !== reverieSlug) {
    return json({ ok: false, message: "Check-in is not available for this event." }, 404);
  }
  const body = await readJson(request);
  try {
    const result = await openScanSession(String(body?.phone ?? ""), member.email);
    return result.ok ? json(result) : json(result, 400);
  } catch {
    return json({ ok: false, message: "The scanner link could not be created. Apply the check-in scan migration in this environment." }, 503);
  }
});
