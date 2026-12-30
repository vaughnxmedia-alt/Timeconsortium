import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LAUNCH_AT, catalogTotals, categories, classifyPayment, configChecks, csv, includedTaxCents, laneFor, salesPhase } from "../src/lib/ticketing/catalog.mjs";

test("approved prices and inventory", () => {
  const table = (id) => categories[id].releases.map((r) => [r.priceCents / 100, r.inventory]);
  assert.deepEqual(table("ga"), [[40, 25], [50, 100], [65, 25]]);
  assert.deepEqual(table("vip"), [[85, 10], [100, 30], [125, 10]]);
  assert.deepEqual(catalogTotals((_, r) => r === "early"), { inventory: 35, grossCents: 185000 });
  assert.deepEqual(catalogTotals((_, r) => r === "regular"), { inventory: 130, grossCents: 800000 });
  assert.deepEqual(catalogTotals((_, r) => r === "final"), { inventory: 35, grossCents: 287500 });
  assert.equal(catalogTotals((c) => c === "ga").inventory, 150);
  assert.equal(catalogTotals((c) => c === "vip").inventory, 50);
  assert.deepEqual(catalogTotals(), { inventory: 200, grossCents: 1272500 });
});

test("launch is midnight CST on January 1, 2027 and matches the site", () => {
  assert.equal(new Date(LAUNCH_AT).toISOString(), "2027-01-01T06:00:00.000Z");
  assert.ok(readFileSync(new URL("../src/config/site.ts", import.meta.url), "utf8").includes(`launchAt: "${LAUNCH_AT}"`));
  const at = Date.parse(LAUNCH_AT);
  const state = { settings: { sales_close_at: "2027-03-21T02:00:00Z" } };
  assert.equal(salesPhase("production", state, true, at - 1), "upcoming");
  assert.equal(salesPhase("production", state, true, at), "open");
  assert.equal(salesPhase("production", state, false, at), "closed");
  assert.equal(salesPhase("sandbox", state, true, at - 86400000), "open");
  assert.equal(salesPhase("production", state, true, Date.parse("2027-03-22")), "ended");
});

test("only the production deployment uses live inventory and live credentials", () => {
  assert.equal(laneFor("production"), "production");
  for (const value of ["preview", "development", "", undefined]) assert.equal(laneFor(value), "sandbox");
  const live = {
    VERCEL_ENV: "production", SUPABASE_URL: "u", SUPABASE_SECRET_KEY: "k", SQUARE_ENVIRONMENT: "production",
    SQUARE_APPLICATION_ID: "sq0idp-x", SQUARE_ACCESS_TOKEN: "t", SQUARE_LOCATION_ID: "l",
    SQUARE_WEBHOOK_SIGNATURE_KEY: "s", SQUARE_WEBHOOK_NOTIFICATION_URL: "https://www.timelessconsortium.com/api/square-webhook",
    RESEND_API_KEY: "re_x", RESEND_FROM_WELCOME: "a@b.c", TICKETS_SALES_APPROVED: "true",
  };
  const ready = (over) => configChecks((k) => ({ ...live, ...over })[k] ?? "").every((c) => c.ok || !c.required);
  assert.equal(ready({}), true);
  assert.equal(ready({ TICKETS_SALES_APPROVED: "" }), false);
  assert.equal(ready({ SQUARE_ENVIRONMENT: "sandbox" }), false);
  assert.equal(ready({ SQUARE_APPLICATION_ID: "sandbox-sq0idb-x" }), false);
  assert.equal(ready({ SQUARE_WEBHOOK_SIGNATURE_KEY: "" }), false);
  assert.equal(ready({ RESEND_API_KEY: "" }), false);
  assert.equal(ready({ VERCEL_ENV: "preview" }), false, "preview refuses live Square credentials");
  assert.equal(ready({ VERCEL_ENV: "preview", SQUARE_ENVIRONMENT: "sandbox", SQUARE_APPLICATION_ID: "sandbox-sq0idb-x", TICKETS_SALES_APPROVED: "" }), true);
});

test("payment outcomes", () => {
  const err = (category, code = "X") => ({ errors: [{ category, code }] });
  assert.equal(classifyPayment(200, { payment: { id: "p", status: "COMPLETED" } }).outcome, "completed");
  assert.equal(classifyPayment(200, { payment: { id: "p", status: "PENDING" } }).outcome, "uncertain");
  assert.equal(classifyPayment(400, err("PAYMENT_METHOD_ERROR", "GENERIC_DECLINE")).outcome, "failed");
  assert.equal(classifyPayment(400, err("INVALID_REQUEST_ERROR")).outcome, "failed");
  assert.equal(classifyPayment(400, err("INVALID_REQUEST_ERROR", "IDEMPOTENCY_KEY_REUSED")).outcome, "uncertain");
  assert.equal(classifyPayment(500, err("API_ERROR")).outcome, "uncertain");
  assert.equal(classifyPayment(502, {}).outcome, "uncertain");
  assert.equal(classifyPayment(429, err("RATE_LIMIT_ERROR"), true).outcome, "uncertain");
});

test("tax-inclusive prices keep the advertised total", () => {
  assert.equal(includedTaxCents(4000), 305);
  assert.equal(includedTaxCents(12500), 953);
  assert.equal(4000 - includedTaxCents(4000) + includedTaxCents(4000), 4000);
});

test("csv export neutralizes formulas", () => {
  assert.equal(csv([["=1+1", 'a"b', 3]]), `"'=1+1","a""b","3"`);
});
