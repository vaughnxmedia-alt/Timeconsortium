import type { APIRoute } from "astro";
import { bearerMatches } from "../../../lib/marketing/core.mjs";
import { drainMarketing, marketingConfig } from "../../../lib/marketing/service";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const headers = { "Cache-Control": "no-store" };
  const config = marketingConfig();
  if (!bearerMatches(request.headers.get("authorization"), config.cronSecret)) {
    return new Response(null, { status: 401, headers });
  }
  if (!config.campaigns) return Response.json({ ok: true, skipped: true }, { headers });
  try {
    return Response.json({ ok: true, processed: await drainMarketing() }, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
};
