// Exercises the real Square sandbox with the same request shapes the ticket checkout uses.
// Usage: node --env-file=.env scripts/square-sandbox-check.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { REQUIRED_WEBHOOK_EVENTS, classifyPayment } from "../src/lib/ticketing/catalog.mjs";

const read = (name) => (process.env[name] ?? "").trim();
const token = read("SQUARE_ACCESS_TOKEN");
const location = read("SQUARE_LOCATION_ID");
const appId = read("SQUARE_APPLICATION_ID") || read("PUBLIC_SQUARE_APPLICATION_ID");
if (read("SQUARE_ENVIRONMENT") !== "sandbox" || !token || !location) {
  console.error("Set SQUARE_ENVIRONMENT=sandbox, SQUARE_ACCESS_TOKEN, and SQUARE_LOCATION_ID from the Square sandbox.");
  process.exit(2);
}

async function call(path, body) {
  const response = await fetch(`https://connect.squareupsandbox.com${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Square-Version": "2025-10-16", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, json: await response.json().catch(() => ({})) };
}
const request = (source, amount) => {
  const id = randomUUID();
  return {
    idempotency_key: id, source_id: source, amount_money: { amount, currency: "USD" }, location_id: location,
    autocomplete: true, reference_id: id, buyer_email_address: "guest@example.com", note: "tc-ticket:TEST sandbox check",
  };
};
const outcome = (r, replay) => classifyPayment(r.status, r.json, replay);
const detail = (r) => `${r.status} ${r.json.errors?.map((e) => `${e.category}/${e.code}`).join(",") ?? ""}`;

if (appId) assert.ok(appId.startsWith("sandbox-sq0idb-"), "SQUARE_APPLICATION_ID is not a sandbox ID");
else console.warn("warn SQUARE_APPLICATION_ID is not set");

const loc = await call(`/v2/locations/${encodeURIComponent(location)}`);
assert.equal(loc.status, 200, detail(loc));
assert.equal(loc.json.location.status, "ACTIVE");
assert.equal(loc.json.location.currency, "USD");
assert.ok(loc.json.location.capabilities?.includes("CREDIT_CARD_PROCESSING"));
console.log("ok location can take USD card payments");

const begin = new Date(Date.now() - 120_000).toISOString();
const good = request("cnon:card-nonce-ok", 8000);
const first = await call("/v2/payments", good);
assert.equal(outcome(first).outcome, "completed", detail(first));
const payment = first.json.payment;
assert.equal(payment.amount_money.amount, 8000);
assert.equal(payment.reference_id, good.reference_id);
assert.equal(payment.location_id, location);
console.log("ok payment completed for the exact amount");

const again = await call("/v2/payments", good);
assert.equal(outcome(again, true).payment?.id, payment.id, detail(again));
console.log("ok replayed request did not charge twice");

const list = await call(`/v2/payments?${new URLSearchParams({ begin_time: begin, location_id: location, sort_order: "ASC", limit: "100" })}`);
assert.equal(list.status, 200, detail(list));
assert.ok(list.json.cursor || list.json.payments?.some((p) => p.id === payment.id));
console.log("ok payment lookup for reconciliation");

for (const source of ["cnon:card-nonce-declined", "cnon:card-nonce-rejected-cvv", "cnon:card-nonce-rejected-postalcode", "cnon:card-nonce-rejected-expiration"]) {
  const bad = request(source, 4000);
  const declined = await call("/v2/payments", bad);
  assert.equal(outcome(declined).outcome, "failed", `${source}: ${detail(declined)}`);
  const replayed = await call("/v2/payments", bad);
  assert.equal(outcome(replayed, true).outcome, "failed", `${source} replay: ${detail(replayed)}`);
}
console.log("ok declined cards release holds");

const refundBody = { idempotency_key: `${good.reference_id.replace(/-/g, "")}-0`, payment_id: payment.id, amount_money: { amount: 4000, currency: "USD" }, reason: "Sandbox check" };
const refund = await call("/v2/refunds", refundBody);
assert.equal(refund.status, 200, detail(refund));
assert.ok(["PENDING", "COMPLETED"].includes(refund.json.refund.status), refund.json.refund.status);
assert.equal((await call("/v2/refunds", refundBody)).json.refund?.id, refund.json.refund.id);
assert.equal((await call(`/v2/refunds/${refund.json.refund.id}`)).status, 200);
console.log(`ok partial refund accepted (${refund.json.refund.status})`);

const hooks = await call("/v2/webhooks/subscriptions?limit=100");
const url = read("SQUARE_WEBHOOK_NOTIFICATION_URL");
const subscribed = (hooks.json.subscriptions ?? []).some(
  (s) => s.enabled && s.notification_url === url && REQUIRED_WEBHOOK_EVENTS.every((e) => s.event_types?.includes(e)),
);
console.log(subscribed ? "ok webhook subscription" : "warn no webhook subscription for SQUARE_WEBHOOK_NOTIFICATION_URL with all payment and refund events");
