export const prerender = false;

import type { APIRoute } from "astro";
import { waitMessage } from "../../../lib/backend/limit";
import { isCategory } from "../../../lib/ticketing/catalog.mjs";
import { allow, lane, rpc, type Result } from "../../../lib/ticketing/db";
import { flushEmails } from "../../../lib/ticketing/email";
import { address, guarded, json, readJson } from "../../../lib/ticketing/http";
import { clean, cleanEmail, messageFor, salesGate } from "../../../lib/ticketing/service";

export const POST: APIRoute = guarded(async (context) => {
  const body = await readJson(context.request);
  const name = clean(body?.name, 120);
  const email = cleanEmail(body?.email);
  const quantity = body?.quantity;
  if (!body || !isCategory(body.category) || !name || !email || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    return json({ ok: false, message: "Enter your name and a valid email address." }, 400);
  }
  const gate = await salesGate();
  if (gate.phase !== "open") return json({ ok: false, message: messageFor({ ok: false, code: "closed" }) }, 403);
  if (!(await allow("waitlist", address(context), 5))) return json({ ok: false, message: waitMessage }, 429);
  const result = await rpc<Result>("join_waitlist", { p_env: lane(), p_input: { category: body.category, name, email, quantity } });
  if (!result.ok) return json({ ok: false, message: messageFor(result) }, 409);
  if (result.id) await flushEmails({ waitlist: result.id });
  return json({ ok: true });
});
