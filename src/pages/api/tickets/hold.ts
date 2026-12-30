export const prerender = false;

import type { APIRoute } from "astro";
import { lane, rpc, tokenPattern } from "../../../lib/ticketing/db";
import { HOLD_COOKIE, guarded, json, readJson } from "../../../lib/ticketing/http";
import { currentOrder } from "../../../lib/ticketing/service";

export const GET: APIRoute = guarded(async ({ cookies }) => {
  const token = cookies.get(HOLD_COOKIE)?.value ?? "";
  const order = await currentOrder(token);
  if (!order) return json({ status: "missing" }, 404);
  return json({ status: order.status, next: order.status === "paid" ? `/tickets/order/${token}` : "/tickets/checkout" });
});

export const POST: APIRoute = guarded(async ({ request, cookies }) => {
  const body = await readJson(request);
  const token = cookies.get(HOLD_COOKIE)?.value ?? "";
  if (body?.action !== "cancel") return json({ ok: false }, 400);
  if (tokenPattern.test(token)) await rpc("cancel_hold", { p_env: lane(), p_token: token });
  cookies.delete(HOLD_COOKIE, { path: "/" });
  return json({ ok: true, next: "/tickets" });
});
