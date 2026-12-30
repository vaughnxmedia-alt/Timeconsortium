import { env } from "../backend/env";
import { REQUIRED_WEBHOOK_EVENTS, categoryLabel, classifyPayment, releaseLabel } from "./catalog.mjs";
import { lane, localOverride, type Order } from "./db";

export const TICKET_NOTE_PREFIX = "tc-ticket:";

export type SquarePayment = {
  id: string;
  status: string;
  order_id?: string;
  location_id?: string;
  reference_id?: string;
  note?: string;
  receipt_url?: string;
  amount_money?: { amount?: number; currency?: string };
  processing_fee?: { amount_money?: { amount?: number; currency?: string } }[];
  refund_ids?: string[];
};

export function processingFeeCents(payment: SquarePayment) {
  return (payment.processing_fee ?? []).reduce((sum, fee) => sum + (fee.amount_money?.amount ?? 0), 0);
}

export type SquareRefund = {
  id: string;
  status: string;
  payment_id?: string;
  location_id?: string;
  reason?: string;
  amount_money?: { amount?: number; currency?: string };
};

export type Outcome = {
  outcome: "completed" | "failed" | "uncertain";
  payment: SquarePayment | null;
  reason?: string;
  declined?: boolean;
};

export function applicationId() {
  return env("SQUARE_APPLICATION_ID") || env("PUBLIC_SQUARE_APPLICATION_ID");
}

export function locationId() {
  return env("SQUARE_LOCATION_ID");
}

/** Ticket payments only run when the configured Square environment matches this deployment. */
export function squareReady() {
  return env("SQUARE_ENVIRONMENT") === lane() && Boolean(env("SQUARE_ACCESS_TOKEN") && locationId());
}

export function sdkUrl() {
  const local = localOverride("TICKETING_LOCAL_SQUARE_URL");
  if (local) return `${local}/v1/square.js`;
  return lane() === "production" ? "https://web.squarecdn.com/v1/square.js" : "https://sandbox.web.squarecdn.com/v1/square.js";
}

function host() {
  const local = localOverride("TICKETING_LOCAL_SQUARE_URL");
  if (local) return local;
  return lane() === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
}

async function call(path: string, body?: unknown, timeout = 15000) {
  if (!squareReady()) throw new Error("Square is not configured for this environment.");
  const response = await fetch(`${host()}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${env("SQUARE_ACCESS_TOKEN")}`,
      "Square-Version": "2025-10-16",
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, ok: response.ok, json };
}

/** The request body is derived only from stored order data so a replay is identical. */
export async function charge(order: Order, replay = false): Promise<Outcome> {
  try {
    const { status, json } = await call("/v2/payments", {
      idempotency_key: order.id,
      source_id: order.payment_source,
      amount_money: { amount: order.total_cents, currency: "USD" },
      location_id: locationId(),
      autocomplete: true,
      reference_id: order.id,
      buyer_email_address: order.email,
      note: `${TICKET_NOTE_PREFIX}${order.reference} ${order.quantity} x ${categoryLabel(order.category)} (${releaseLabel(order.release)})`,
    });
    const outcome = classifyPayment(status, json, replay) as Outcome;
    if (outcome.outcome !== "completed") {
      console.error("Square ticket payment", order.reference, status, json.errors?.[0]?.code ?? json.payment?.status ?? "");
    }
    return outcome;
  } catch {
    console.error("Square ticket payment outcome unknown", order.reference);
    return { outcome: "uncertain", payment: null };
  }
}

export async function getPayment(id: string): Promise<SquarePayment> {
  const { ok, json, status } = await call(`/v2/payments/${encodeURIComponent(id)}`);
  if (!ok || !json.payment) throw new Error(`Square payment lookup failed (${status})`);
  return json.payment;
}

export async function findPayment(order: Order): Promise<SquarePayment | null> {
  const begin = new Date(Date.parse(order.processing_at ?? order.created_at) - 120_000).toISOString();
  let cursor = "";
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ begin_time: begin, location_id: locationId(), sort_order: "ASC", limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const { ok, json, status } = await call(`/v2/payments?${query}`);
    if (!ok) throw new Error(`Square payment search failed (${status})`);
    const match = ((json.payments ?? []) as SquarePayment[]).filter((p) => p.reference_id === order.id);
    const found = match.find((p) => p.status === "COMPLETED") ?? match[0];
    if (found) return found;
    cursor = json.cursor ?? "";
    if (!cursor) break;
  }
  return null;
}

export async function createRefund(order: Order, amount: number, reason: string) {
  const attempt = order.refunds.length;
  try {
    const { ok, json, status } = await call("/v2/refunds", {
      idempotency_key: `${order.id.replace(/-/g, "")}-${attempt}`,
      payment_id: order.square_payment_id,
      amount_money: { amount, currency: "USD" },
      reason: reason.slice(0, 190) || "Ticket refund",
    });
    if (ok && json.refund) return { refund: json.refund as SquareRefund, error: "" };
    console.error("Square refund failed", order.reference, status, json.errors?.[0]?.code ?? "");
    return { refund: null, error: "Square did not accept the refund." };
  } catch {
    return { refund: null, error: "Square did not respond. Try again; the same refund will not be issued twice." };
  }
}

export async function getRefund(id: string): Promise<SquareRefund> {
  const { ok, json, status } = await call(`/v2/refunds/${encodeURIComponent(id)}`);
  if (!ok || !json.refund) throw new Error(`Square refund lookup failed (${status})`);
  return json.refund;
}

export async function verifySquare() {
  const checks: { id: string; label: string; ok: boolean; required: boolean }[] = [];
  const required = lane() === "production";
  try {
    const { ok, json } = await call(`/v2/locations/${encodeURIComponent(locationId())}`, undefined, 6000);
    const location = json.location;
    checks.push({
      id: "square-live",
      label: "Square accepts the token and the location can take card payments in USD",
      ok: Boolean(ok && location?.status === "ACTIVE" && location?.currency === "USD" && location?.capabilities?.includes("CREDIT_CARD_PROCESSING")),
      required: true,
    });
  } catch {
    checks.push({ id: "square-live", label: "Square could not be reached", ok: false, required: true });
    return checks;
  }
  const url = env("SQUARE_WEBHOOK_NOTIFICATION_URL");
  let subscribed = false;
  if (url) {
    try {
      const { ok, json } = await call("/v2/webhooks/subscriptions?limit=100", undefined, 6000);
      subscribed =
        ok &&
        (json.subscriptions ?? []).some(
          (s: { enabled?: boolean; notification_url?: string; event_types?: string[] }) =>
            s.enabled && s.notification_url === url && REQUIRED_WEBHOOK_EVENTS.every((e) => s.event_types?.includes(e)),
        );
    } catch {
      subscribed = false;
    }
  }
  checks.push({
    id: "webhook-live",
    label: "Square webhook subscribed to payment and refund events",
    ok: subscribed,
    required,
  });
  return checks;
}
