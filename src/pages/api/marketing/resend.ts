import type { APIRoute } from "astro";
import { verifiedDeliveryEvent } from "../../../lib/marketing/core.mjs";
import { marketingConfig, marketingRpc } from "../../../lib/marketing/service";
import { lane } from "../../../lib/ticketing/db";

export const prerender = false;
const headers = { "Cache-Control": "no-store" };

export const POST: APIRoute = async ({ request }) => {
  const secret = marketingConfig().webhookSecret;
  if (!secret.startsWith("whsec_")) return new Response(null, { status: 404, headers });
  if (Number(request.headers.get("content-length")) > 256_000) return new Response(null, { status: 413, headers });
  let event: ReturnType<typeof verifiedDeliveryEvent>;
  try {
    const raw = await request.text();
    if (raw.length > 256_000) return new Response(null, { status: 413, headers });
    event = verifiedDeliveryEvent(raw, request.headers, secret);
  } catch {
    return new Response(null, { status: 400, headers });
  }
  if (event) {
    try {
      await marketingRpc("webhook", {
        p_env: lane(), p_message: event.id, p_delivery: event.delivery, p_provider: event.provider,
        p_kind: event.kind, p_at: event.at, p_hard: event.hard,
      });
    } catch {
      return new Response(null, { status: 503, headers });
    }
  }
  return new Response(null, { status: 204, headers });
};
