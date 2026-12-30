export const prerender = false;

import type { APIRoute } from "astro";
import { waitMessage } from "../../../lib/backend/limit";
import { allow, tokenPattern } from "../../../lib/ticketing/db";
import { HOLD_COOKIE, address, guarded, json, readJson } from "../../../lib/ticketing/http";
import { pay } from "../../../lib/ticketing/service";

export const POST: APIRoute = guarded(async (context) => {
  const body = await readJson(context.request);
  const token = context.cookies.get(HOLD_COOKIE)?.value ?? "";
  if (!body || !tokenPattern.test(token)) {
    return json({ ok: false, message: "Your reservation could not be found. Please choose your tickets again." }, 400);
  }
  if (!(await allow("pay", address(context), 10))) return json({ ok: false, message: waitMessage }, 429);
  const result = await pay(token, body.source);
  if (!result.ok || !("order" in result) || !result.order) return json({ ok: false, message: result.message }, 409);
  const { status } = result.order;
  return json({ ok: true, status, next: status === "paid" ? `/tickets/order/${token}` : "/tickets/checkout" });
});
