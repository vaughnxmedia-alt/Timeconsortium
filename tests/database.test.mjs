import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { LAUNCH_AT, catalogMatches, settingsChecks, summarize } from "../src/lib/ticketing/catalog.mjs";
import { startDatabase } from "./harness.mjs";

let db;
let terms;
const env = "sandbox";
before(async () => {
  db = await startDatabase();
  terms = (await db.rpc("state", { p_env: env })).settings.checkout_terms;
});
after(() => db?.stop());
beforeEach(() => db.rpc("sandbox_tool", { p_action: "reset", p_category: "", p_actor: "test" }));

const offer = async (category, lane = env) => (await db.rpc("state", { p_env: lane })).offers.find((o) => o.category === category);
const reserve = async (category, quantity, over = {}) => {
  const o = await offer(category);
  return db.rpc("reserve", {
    p_env: env,
    p_input: { category, quantity, release: o.release, unit_cents: o.price_cents, first_name: "Ada", last_name: "Guest",
      email: `${randomUUID()}@example.com`, phone: "4095550100", request_key: randomUUID(), terms, ...over },
  });
};
const begin = (order) => db.rpc("begin_payment", { p_env: env, p_token: order.access_token, p_source: "cnon:card-nonce-ok" });
const confirm = (order, over = {}) => db.rpc("confirm", { p_env: env, p_id: order.id, p_payment: { id: `pay-${order.id}`, status: "COMPLETED", amount_cents: order.total_cents, currency: "USD", ...over } });
const buy = async (category, quantity) => {
  const { order } = await reserve(category, quantity);
  await begin(order);
  return (await confirm(order)).order;
};
const sellOut = async (category) => {
  for (let o = await offer(category); o.release; o = await offer(category)) {
    const start = o.release;
    while (o.release === start) {
      await buy(category, Math.min(8, o.available));
      o = await offer(category);
    }
    return o;
  }
};
const refund = (order, amount, over = {}) => db.rpc("record_refund", { p_env: env, p_refund: { id: `r-${randomUUID()}`, payment_id: order.square_payment_id, status: "COMPLETED", amount_cents: amount, currency: "USD", ...over } });
const checkIn = (code, lane = env) => db.rpc("check_in", { p_env: lane, p_code: code, p_actor: "door@example.com" });
const expire = (order) => db.sql("update ticketing_orders set expires_at = now() - interval '1 second' where id = $1", [order.id]);

test("database catalog matches approved pricing and launch time", async () => {
  for (const lane of ["sandbox", "production"]) assert.ok(catalogMatches((await db.rpc("state", { p_env: lane })).catalog));
  const live = await db.rpc("state", { p_env: "production" });
  assert.equal(Date.parse(live.settings.launch_at), Date.parse(LAUNCH_AT));
  assert.equal(live.settings.approved_at, null);
  assert.equal(live.settings.venue_capacity, 250);
  assert.equal(live.settings.capacity_confirmed, false);
  assert.equal(live.settings.tax_rate_bps, 825);
  assert.equal(live.settings.tax_inclusive, true);
  assert.match(live.settings.checkout_terms, /March 20, 2027/);
  assert.match(live.settings.refund_policy, /office@timelessconsortium.com/);
  assert.ok(settingsChecks("production", live).some((c) => c.required && !c.ok));
  assert.equal(settingsChecks("production", live).find((c) => c.id === "capacity").ok, false);
  assert.equal(settingsChecks("production", live).find((c) => c.id === "tax").ok, false);
});

test("releases advance independently on confirmed sales and end in a waitlist", async () => {
  assert.equal((await offer("ga")).price_cents, 4000);
  assert.equal((await sellOut("ga")).price_cents, 5000);
  assert.equal((await offer("vip")).price_cents, 8500);
  assert.equal((await sellOut("vip")).price_cents, 10000);
  assert.equal((await sellOut("ga")).price_cents, 6500);
  assert.equal((await sellOut("vip")).price_cents, 12500);
  assert.equal((await db.rpc("join_waitlist", { p_env: env, p_input: { category: "ga", name: "W", email: "w@example.com", quantity: 1 } })).code, "not_sold_out");
  assert.equal((await sellOut("ga")).status, "sold_out");
  assert.equal((await offer("vip")).status, "available");
  assert.ok((await db.rpc("join_waitlist", { p_env: env, p_input: { category: "ga", name: "W", email: "w@example.com", quantity: 2 } })).id);
  assert.equal((await sellOut("vip")).status, "sold_out");
  const totals = summarize((await db.rpc("report", { p_env: env })).orders);
  assert.equal(totals.sold, 200);
  assert.equal(totals.grossCents, 1272500);
});

test("holds do not raise prices; expired and failed holds return", async () => {
  const a = (await reserve("vip", 8)).order;
  const b = (await reserve("vip", 2)).order;
  assert.equal(Date.parse(a.expires_at) - Date.parse(a.created_at), 600000);
  let o = await offer("vip");
  assert.deepEqual([o.status, o.price_cents, o.available], ["reserved", 8500, 0]);
  await expire(a);
  assert.equal((await offer("vip")).available, 8);
  assert.equal((await begin(a)).code, "expired");
  await begin(b);
  await expire(b);
  assert.equal((await offer("vip")).available, 8, "uncertain payment keeps its seats");
  assert.equal(await db.rpc("fail", { p_env: env, p_id: b.id, p_reason: "declined" }), true);
  assert.equal((await offer("vip")).available, 10);
});

test("stale prices, wrong prices, and bad quantities are rejected", async () => {
  assert.equal((await reserve("ga", 1, { unit_cents: 100 })).code, "price_changed");
  assert.equal((await reserve("ga", 1, { release: "regular", unit_cents: 5000 })).code, "price_changed");
  assert.equal((await reserve("ga", 0)).code, "quantity");
  assert.equal((await reserve("ga", 9)).code, "quantity");
  assert.equal((await reserve("ga", 1, { terms: "other" })).code, "terms");
  await sellOut("vip");
  assert.equal((await reserve("vip", 1, { release: "early", unit_cents: 8500 })).code, "price_changed");
});

test("simultaneous buyers cannot oversell or double charge", async () => {
  const results = await Promise.all(Array.from({ length: 30 }, () => reserve("vip", 1, { release: "early", unit_cents: 8500 })));
  const won = results.filter((r) => r.ok);
  assert.equal(won.length, 10);
  const starts = await Promise.all(Array.from({ length: 5 }, () => begin(won[0].order)));
  assert.equal(starts.filter((r) => r.ok).length, 1);
  const confirms = await Promise.all(Array.from({ length: 5 }, () => confirm(won[0].order)));
  assert.equal(confirms.filter((r) => !r.duplicate).length, 1);
  const [{ n }] = await db.sql("select count(*)::int n from ticketing_passes");
  assert.equal(n, 1);
  const claims = (await Promise.all([db.rpc("claim_emails", { p_env: env }), db.rpc("claim_emails", { p_env: env })])).flat();
  assert.equal(claims.length, 1);
});

test("passes require a matching completed payment", async () => {
  const { order } = await reserve("ga", 2);
  assert.equal(order.passes.length, 0);
  assert.equal((await confirm(order)).code, "mismatch");
  await begin(order);
  assert.equal((await confirm(order, { status: "PENDING" })).code, "not_completed");
  assert.equal((await confirm(order, { amount_cents: 100 })).code, "mismatch");
  const paid = (await confirm(order)).order;
  assert.equal(new Set(paid.passes.map((p) => p.code)).size, 2);
  assert.equal(paid.email, order.email);
  assert.equal(paid.mail.status, "pending");
  assert.equal("payment_source" in paid, false);
});

test("check-in works once, even concurrently", async () => {
  const order = await buy("ga", 1);
  const results = await Promise.all(Array.from({ length: 6 }, () => checkIn(order.passes[0].code)));
  assert.equal(results.filter((r) => r.result === "checked_in").length, 1);
  assert.equal(results.filter((r) => r.result === "duplicate").length, 5);
  assert.equal((await checkIn("nope")).result, "invalid");
  assert.equal((await checkIn(order.passes[0].code, "production")).result, "invalid");
});

test("refunds void tickets and never reopen an expired price", async () => {
  const order = await buy("ga", 3);
  await refund(order, 4000, { id: "r1", status: "PENDING" });
  assert.equal((await checkIn(order.passes[0].code)).result, "refund_pending");
  let r = await refund(order, 4000, { id: "r1" });
  assert.equal(r.order.refunded_quantity, 1);
  assert.equal((await refund(order, 4000, { id: "r1" })).duplicate, true);
  assert.equal((await offer("ga")).available, 23);
  assert.equal((await checkIn(order.passes[2].code)).result, "void");
  await sellOut("ga");
  r = await refund(order, 8000);
  assert.equal(r.order.status, "refunded");
  let o = await offer("ga");
  assert.deepEqual([o.release, o.available], ["regular", 102]);
  await sellOut("ga");
  await sellOut("ga");
  const report = await db.rpc("report", { p_env: env });
  const early = report.orders.find((x) => x.release === "early" && x.status === "paid");
  await refund(early, early.total_cents);
  o = await offer("ga");
  assert.deepEqual([o.release, o.price_cents, o.available], ["final", 6500, early.quantity]);
});

test("complimentary and sponsor tickets respect venue capacity", async () => {
  const give = (kind, quantity) => db.rpc("allocate", { p_env: env, p_actor: "owner", p_input: { kind, category: "vip", quantity, first_name: "S", last_name: "P", email: "s@example.com" } });
  const comp = await give("complimentary", 30);
  assert.equal(comp.order.passes.length, 30);
  assert.equal((await give("sponsor", 21)).available, 20);
  assert.ok((await give("sponsor", 20)).ok);
  assert.equal((await offer("vip")).available, 10);
  const report = await db.rpc("report", { p_env: env });
  assert.deepEqual([report.occupancy.complimentary, report.occupancy.sponsor, summarize(report.orders).sold], [30, 20, 0]);
  assert.ok((await db.rpc("revoke", { p_env: env, p_id: comp.order.id, p_actor: "owner" })).ok);
  assert.equal((await checkIn(comp.order.passes[0].code)).result, "void");
});

test("production stays closed until approved and launched, apart from sandbox", async () => {
  await buy("ga", 2);
  const live = "production";
  const input = { category: "ga", quantity: 1, release: "early", unit_cents: 4000, first_name: "A", last_name: "B", email: "a@example.com", terms: "T" };
  const set = (p_input) => db.rpc("update_settings", { p_env: live, p_input, p_actor: "owner" });
  assert.equal((await db.rpc("state", { p_env: live })).settings.funnel_preview, true);
  await db.sql("update ticketing_settings set funnel_preview = false where environment = 'production'");
  assert.equal((await db.rpc("reserve", { p_env: live, p_input: input })).code, "closed");
  assert.equal((await set({ action: "approve" })).code, "unconfirmed");
  await set({ action: "save", venue_capacity: "220", checkout_terms: "T", refund_policy: "R", tax_treatment: "X" });
  const saved = (await db.rpc("state", { p_env: live })).settings;
  assert.equal(saved.capacity_confirmed, false);
  assert.equal(saved.policies_confirmed, false);
  assert.equal(saved.tax_confirmed, false);
  assert.equal(saved.approved_at, null);
  assert.equal((await set({ action: "approve" })).code, "unconfirmed");
  const confirm = { action: "approve", confirm_capacity: "true", confirm_policies: "true", confirm_tax: "true" };
  assert.equal((await set(confirm)).code, "email_unverified");
  await set({ action: "email_verified" });
  assert.ok((await set(confirm)).ok);
  const approved = (await db.rpc("state", { p_env: live })).settings;
  assert.equal(approved.approved_by, "owner");
  assert.equal(approved.approved_policy_version, approved.policy_version);
  assert.ok(approved.capacity_confirmed && approved.policies_confirmed && approved.tax_confirmed);
  await db.sql("update ticketing_settings set launch_at = now() + interval '1 day' where environment = 'production'");
  assert.equal((await db.rpc("reserve", { p_env: live, p_input: input })).code, "closed");
  await db.sql("update ticketing_settings set launch_at = now() - interval '1 second', sales_close_at = now() + interval '1 day' where environment = 'production'");
  assert.equal((await offer("ga", live)).available, 25);
  assert.ok((await db.rpc("reserve", { p_env: live, p_input: input })).ok);
  await db.rpc("sandbox_tool", { p_action: "reset", p_category: "", p_actor: "t" });
  assert.equal((await db.rpc("report", { p_env: live })).orders.length, 1);
});

test("sandbox tools, reminders, resend, and rate limits", async () => {
  await db.rpc("sandbox_tool", { p_action: "fill_most", p_category: "ga", p_actor: "t" });
  assert.equal((await offer("ga")).available, 1);
  await db.rpc("sandbox_tool", { p_action: "fill", p_category: "ga", p_actor: "t" });
  assert.equal((await offer("ga")).release, "regular");
  const order = await buy("vip", 1);
  assert.equal((await db.rpc("resend", { p_env: env, p_id: order.id, p_actor: "t" })).code, "in_progress");
  const [mail] = await db.rpc("claim_emails", { p_env: env, p_order: order.id });
  assert.ok(await db.rpc("finish_email", { p_id: mail.id, p_status: "sent", p_provider: "x", p_error: "" }));
  assert.ok((await db.rpc("queue_reminders", { p_env: env, p_campaign: "c", p_message: "", p_actor: "t" })) > 0);
  assert.equal(await db.rpc("queue_reminders", { p_env: env, p_campaign: "c", p_message: "", p_actor: "t" }), 0);
  assert.deepEqual(await db.rpc("unsettled", { p_env: env }), { orders: [], refunds: [] });
  assert.ok(await db.rpc("allow", { p_env: env, p_bucket: "b", p_max: 1 }));
  assert.equal(await db.rpc("allow", { p_env: env, p_bucket: "b", p_max: 1 }), false);
});

test("public roles cannot reach ticketing data or functions", async () => {
  const rows = await db.sql(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'ticketing%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
  assert.deepEqual(rows, []);
  const tables = await db.sql(`select tablename from pg_tables where tablename like 'ticketing%' and (not rowsecurity or has_table_privilege('anon', 'public.' || tablename, 'select'))`);
  assert.deepEqual(tables, []);
});
