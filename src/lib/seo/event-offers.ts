import { tickets } from "../../config/site";
import { categoryLabel, FUNNEL_PREVIEW } from "../ticketing/catalog.mjs";
import { lane } from "../ticketing/db";
import { publicOffers, salesGate } from "../ticketing/service";
import { eligibleEventOffers } from "./metadata.mjs";

/** Reuse the production shop's live state without affecting launch or purchase handling. */
export async function publishedEventOffers() {
  const launch = Date.parse(tickets.launchAt);
  if (lane() !== "production" || !Number.isFinite(launch) || Date.now() < launch) return [];
  try {
    const gate = await salesGate();
    if (!gate.state) return [];
    return eligibleEventOffers({
      lane: gate.lane,
      phase: gate.phase,
      passed: gate.checks.every((check) => check.ok || !check.required),
      preview: FUNNEL_PREVIEW && Boolean(gate.state.settings.funnel_preview),
      launchAt: tickets.launchAt,
      now: Date.parse(gate.state.server_now),
    }, publicOffers(gate.state)).map(({ category, priceCents }: { category: string; priceCents: number }) => ({
      name: categoryLabel(category),
      priceCents,
    }));
  } catch {
    // Missing or stale data must not prevent the event page from rendering.
    return [];
  }
}
