import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { attribution, csv, dateContext, geography, publicDocument, publicPage } from "../src/lib/analytics/model.mjs";
import { startDatabase } from "./harness.mjs";

test("manual public route allowlist never aliases private paths or tokens", () => {
  for (const path of ["/staff", "/staff/analytics", "/api/visitor-intelligence", "/tickets/checkout",
    "/tickets/order/secret", "/tickets?email=private", "/tickets/", "/undefined", "/about#people"]) {
    assert.equal(publicPage(path), null, path);
  }
  assert.deepEqual(publicPage("/about"), { path: "/about", event: null });
  assert.deepEqual(publicDocument("/about/"), { path: "/about", event: null });
  assert.equal(publicDocument("//"), null);
  assert.equal(publicDocument("/tickets/order/token/"), null);
  assert.deepEqual(publicPage("/tickets"), { path: "/tickets", event: "reverie-and-ember" });
});

test("attribution rejects full URLs and private values, and distinguishes known AI, search and campaigns", () => {
  assert.equal(attribution({ referrer: "gemini.google.com" }, "example.com").channel, "AI assistant referral");
  assert.equal(attribution({ referrer: "www.google.co.uk" }, "example.com").channel, "Organic search");
  assert.equal(attribution({ referrer: "notgoogle.com" }, "example.com").channel, "Other referral");
  assert.equal(attribution({ referrer: "chatgpt.com.example.net" }, "example.com").channel, "Other referral");
  assert.equal(attribution({ referrer: "chatgpt.com", medium: "PPC" }, "example.com").channel, "Paid campaign");
  assert.deepEqual(attribution({
    referrer: "https://example.net/private?token=x", source: "person@example.net",
    medium: "https://example.net", campaign: "spring_2027",
  }, "example.com"), { referrer: "", source: "", medium: "", campaign: "spring_2027", channel: "Tagged campaign" });
  assert.equal(attribution({ referrer: "www.timelessconsortium.com" }, "preview.vercel.app").referrer, "");
  const headers = new Headers({ "x-vercel-ip-country": "US", "x-vercel-ip-country-region": "TX", "x-vercel-ip-city": "Austin" });
  assert.deepEqual(geography(headers, false), { country: "", region: "" });
  assert.deepEqual(geography(headers, true), { country: "US", region: "TX" });
});

test("Chicago calendar date ranges use equal calendar-day comparisons and reject invalid dates", () => {
  const now = new Date("2027-03-16T03:00:00Z");
  assert.deepEqual(dateContext(new URLSearchParams("from=2027-03-13&to=2027-03-15"), now), {
    from: "2027-03-13", to: "2027-03-15", previousFrom: "2027-03-10", previousTo: "2027-03-12",
  });
  assert.equal(dateContext(new URLSearchParams("from=&to="), now).to, "2027-03-15");
  for (const query of ["from=2027-02-29", "from=2027-03-16", "to=2027-03-16", "from=2026-03-01"]) {
    assert.ok(dateContext(new URLSearchParams(query), now).error, query);
  }
});

test("aggregate CSV quotes data and escapes spreadsheet formulas", () => {
  assert.equal(csv([["=SUM(1,2)", "comma, quote\"", "\t=1", 42]]), `"\'=SUM(1,2)","comma, quote""","\'\t=1","42"\r\n`);
});

test("local SQL isolates lanes, rotates sessions, counts active time idempotently and suppresses small geography cohorts", async (t) => {
  const db = await startDatabase();
  const client = await db.pool.connect();
  t.after(async () => { client.release(); await db.stop(); });
  const asRole = async (role, query, args) => {
    await client.query(`set role ${role}`);
    try { return (await client.query(query, args)).rows[0]?.value; }
    finally { await client.query("reset role"); }
  };
  const run = (query, args) => asRole("service_role", query, args);
  const day = dateContext(new URLSearchParams()).to;
  const event = "reverie-and-ember";
  const report = (lane, selected = null, date = day) => run(
    "select public.tc_visitor_report($1,$2,$3,$3) as value", [lane, selected, date],
  );
  const start = (lane, id = randomUUID(), session = null, selected = event, region = "TX", path = "/tickets") => run(
    "select public.tc_visitor_start($1,$2,$3,$4,$5,'Organic search','google.com','example','organic','test','US',$6) as value",
    [lane, session, id, path, selected, region],
  );
  const active = (session, id, seconds) => run(
    "select public.tc_visitor_active('preview',$1,$2,$3) as value", [session, id, seconds],
  );
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(asRole(role, "select public.tc_visitor_report('preview',null,current_date,current_date) as value"), /permission denied/);
    await assert.rejects(asRole(role, "select id as value from public.tc_visitor_sessions"), /permission denied/);
  }
  const id = randomUUID();
  const first = await start("preview", id);
  assert.equal(await start("preview", id, first), first);
  assert.equal(await start("preview", id, randomUUID()), null);
  assert.equal(await start("preview", randomUUID(), first, null, "", "/about"), first);
  assert.equal(await (active(randomUUID(), id, 100)), false);
  await db.sql("update public.tc_visitor_pages set started_at = now() - interval '30 seconds' where id = $1", [id]);
  assert.equal(await active(first, id, 20), true);
  assert.equal(await active(first, id, 10), true);
  assert.equal(await active(first, id, 20), true);
  assert.equal((await report("preview")).active_seconds, 20);
  assert.equal((await report("preview")).views, 2);
  assert.equal((await report("preview", event)).ticket_sessions, 1);
  assert.equal((await report("preview", event)).views, 1);
  await start("local");
  assert.equal((await report("local")).views, 1);
  assert.equal((await report("preview")).views, 2);
  assert.equal((await report("preview", "another-event")).views, 0);

  for (let i = 0; i < 4; i++) await start("preview");
  let rows = (await report("preview", event)).rows;
  assert.equal(rows.find((item) => item.dimension === "country").sessions, 5);
  assert.equal(rows.find((item) => item.dimension === "region").label, "US-TX");
  await start("preview", undefined, null, event, "CA");
  rows = (await report("preview", event)).rows;
  assert.equal(rows.find((item) => item.dimension === "country").sessions, 6);
  assert.ok(!rows.some((item) => item.dimension === "region"));

  await db.sql("update public.tc_visitor_sessions set seen_at = now() - interval '31 minutes' where id = $1", [first]);
  assert.equal(await active(first, id, 25), false);
  assert.notEqual(await start("preview", randomUUID(), first), first);
  await db.sql("update public.tc_visitor_sessions set started_at = now() - interval '91 days' where id = $1", [first]);
  assert.equal(await run("select public.tc_visitor_prune() as value"), 1);
  assert.equal((await db.sql("select count(*)::int as count from public.tc_visitor_pages where session_id = $1", [first]))[0].count, 0);

  const browser = randomUUID();
  for (let i = 0; i < 5; i++) {
    await run(`select public.tc_visitor_start_identified('local',null,$1,'/about',null,
      'Direct / unattributed','','','','','CA','ON',$2) as value`, [randomUUID(), browser]);
  }
  const identified = await run("select public.tc_visitor_identified_report('local',null,$1,$1) as value", [day]);
  assert.equal(identified.identified_sessions, 5);
  assert.equal(identified.unique_visitors, 1);
  assert.equal(identified.returning_visitors, 1);
  assert.ok(!identified.rows.some((row) => row.dimension === "country"), "Repeated sessions from one browser must not meet the geography threshold");

  assert.equal((await run("select public.tc_visitor_operations($1,$1) as value", [day])).purchases, 0);
  await db.sql(`insert into public.ticketing_orders (
    environment,reference,access_token,status,category,release,quantity,unit_cents,total_cents,
    first_name,email,expires_at,paid_at,tax_cents,processing_fee_cents
  ) values
    ('sandbox','test-paid','test-paid','paid','ga','early',2,4000,8000,'Tester','buyer@example.test',now(),now(),680,350),
    ('sandbox','test-held','test-held','held','ga','early',1,4000,4000,'Tester','hold@example.test',now(),null,0,0),
    ('production','test-excluded','test-excluded','paid','ga','early',1,4000,4000,'Tester','excluded@example.test',now(),now(),0,0)`);
  await db.sql(`insert into public.ticketing_refunds (id,environment,order_id,amount_cents,status)
    select 'test-refund','sandbox',id,4000,'COMPLETED' from public.ticketing_orders where reference = 'test-paid'`);
  const ops = await run("select public.tc_visitor_operations($1,$1) as value", [day]);
  assert.equal(ops.reservation_requests, 2);
  assert.equal(ops.purchases, 1);
  assert.equal(ops.paid_tickets, 2);
  assert.equal(ops.gross_cents, 8000, "Included tax must not be added a second time");
  assert.equal(ops.recorded_tax_cents, 680);
  assert.equal(ops.recorded_fees_cents, 350);
  assert.equal(ops.refunds_cents, 4000);
});
