export const prerender = false;

import type { APIRoute } from "astro";
import { waitMessage } from "../../../lib/backend/limit";
import { allow, databaseConfigured } from "../../../lib/ticketing/db";
import { HOLD_COOKIE, address, guarded, json, readJson } from "../../../lib/ticketing/http";
import { reserve } from "../../../lib/ticketing/service";

export const POST: APIRoute = guarded(async (context) => {
  const body = await readJson(context.request);
  if (!body) return json({ ok: false, message: "Please check your details and try again." }, 400);
  if (!databaseConfigured()) return json({ ok: false, message: "Ticket sales are not open right now." }, 403);
  if (!(await allow("reserve", address(context), 10))) return json({ ok: false, message: waitMessage }, 429);
  const result = await reserve(body, context.cookies.get(HOLD_COOKIE)?.value ?? "");
  if (!result.ok || !("order" in result) || !result.order) {
    return json({ ok: false, code: result.code, message: result.message }, result.code === "closed" ? 403 : 409);
  }
  context.cookies.set(HOLD_COOKIE, result.order.access_token, {
    httpOnly: true,
    sameSite: "lax",
    secure: context.url.protocol === "https:",
    path: "/",
    maxAge: 60 * 60,
  });
  return json({ ok: true, next: "/tickets/checkout" });
});
