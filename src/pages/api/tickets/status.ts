export const prerender = false;

import type { APIRoute } from "astro";
import { guarded, json } from "../../../lib/ticketing/http";
import { publicOffers, salesGate } from "../../../lib/ticketing/service";

export const GET: APIRoute = guarded(async ({ url }) => {
  const gate = await salesGate();
  const open = gate.phase === "open";
  const body: Record<string, unknown> = { open, phase: gate.phase };
  if (open && gate.state && url.searchParams.has("offers")) body.offers = publicOffers(gate.state);
  return json(body, 200, url.searchParams.has("offers") ? "no-store" : "public, max-age=0, s-maxage=15");
});
