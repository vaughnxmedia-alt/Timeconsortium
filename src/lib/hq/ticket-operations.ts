import { listDeskEvents } from "../backend/events";
import type { TicketOrder } from "../backend/orders";
import { eventSelection, reverieSlug } from "./navigation.mjs";
import { databaseConfigured, lane, rpc, type Order, type Report } from "../ticketing/db";

export async function hqEvent(url: URL) {
  return eventSelection(url, await listDeskEvents());
}

export function hasReverieData(event: string | null) {
  return event === "all" || event === reverieSlug;
}

export function eventUrl(path: string, event: string) {
  return `${path}?${new URLSearchParams({ event })}`;
}

export function privateHeaders(headers: Headers) {
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex, nofollow");
}

export async function loadTicketReport(event: string | null) {
  if (!hasReverieData(event) || !databaseConfigured()) return null;
  return rpc<Report>("report", { p_env: lane() }).catch(() => null);
}

export async function loadLegacyOrders(event: string | null) {
  // The legacy ledger is not partitioned and counts toward production occupancy only.
  if (!hasReverieData(event) || lane() !== "production") return [] as TicketOrder[];
  if (!databaseConfigured()) throw new Error("The live legacy order ledger is unavailable.");
  const { listTicketOrders } = await import("../backend/orders");
  return listTicketOrders();
}

export function reconcileLegacy(legacy: TicketOrder[], online: Order[]) {
  const confirmed = new Set(online.filter((order) => order.paid_at && order.square_payment_id).map((order) => order.square_payment_id));
  return legacy.map((order) => ({
    order,
    duplicate: Boolean(order.squarePaymentId && confirmed.has(order.squarePaymentId)),
  }));
}

export function ticketTimestamp(value: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago",
  }).format(parsed);
}
