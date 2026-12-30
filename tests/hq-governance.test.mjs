import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, after, test } from "node:test";
import { startDatabase } from "./harness.mjs";
import { activeDepartment, dayString, departments, eventSelection, hqReturnPath, scopedHref } from "../src/lib/hq/navigation.mjs";

let db;
before(async () => { db = await startDatabase(); });
after(async () => { await db?.stop(); });

test("five departments share event/date context and reject unknown scopes and unsafe deep links", () => {
  assert.equal(departments.length, 5);
  assert.equal(activeDepartment("/staff/audience"), "02");
  assert.equal(activeDepartment("/staff/privacy/consent"), "05");
  assert.equal(eventSelection(new URL("http://local/staff?event=future"), []), null);
  assert.equal(eventSelection(new URL("http://local/staff?event=future"), [{ slug: "future" }]), "future");
  assert.equal(dayString("2027-02-29"), "");
  const filters = { event: "future", from: "2027-01-01", to: "2027-02-01" };
  assert.equal(scopedHref("/staff/analytics", filters), "/staff/analytics?event=future&from=2027-01-01&to=2027-02-01");
  assert.equal(scopedHref("/staff/tickets", filters), "/staff/tickets?event=future");
  assert.equal(hqReturnPath("/staff/analytics/geography?event=future"), "/staff/analytics/geography?event=future");
  for (const unsafe of ["//example.com", "/staff/%2E%2E", "/staff\\evil.com", "/staff/analytics/../../tickets", "/staff/settings/%2f.."]) {
    assert.equal(hqReturnPath(unsafe), "/staff");
  }
});

test("privacy updates and retention write an audit record, never cross environments or replay stale updates", async () => {
  const client = await db.pool.connect();
  try {
    await client.query("set role service_role");
    const change = async (...args) => (await client.query(
      "select public.hq_governance_change($1,$2,$3,$4,$5,$6) as result", args,
    )).rows[0].result;
    assert.equal(await change("sandbox", "staff123", "privacy.received", "access", "Example@example.test", null), true);
    const row = (await client.query("select id, contact_email from public.hq_privacy_requests")).rows[0];
    assert.equal(row.contact_email, "example@example.test");
    assert.equal(await change("production", "staff123", "privacy.update", row.id, "verified", "received"), false);
    assert.equal(await change("sandbox", "staff123", "privacy.update", row.id, "completed", "received"), false);
    assert.equal(await change("sandbox", "staff123", "privacy.update", row.id, "verified", "received"), true);
    assert.equal(await change("sandbox", "staff123", "privacy.update", row.id, "verified", "received"), false);
    assert.equal(await change("sandbox", "staff123", "privacy.update", row.id, "completed", "verified"), true);
    assert.equal(await change("sandbox", "staff123", "retention.update", "analytics", "90", null), true);
    assert.equal((await client.query("select retention_days from public.hq_retention_policies")).rows[0].retention_days, 90);
    const audit = (await client.query("select actor, environment, action, target from public.hq_audit_log")).rows;
    assert.equal(audit.length, 4);
    assert.ok(audit.every((entry) => entry.actor === "staff123" && entry.environment === "sandbox" && !entry.target.includes("@")));
    await assert.rejects(client.query("update public.hq_audit_log set actor = 'other'"), /permission denied/);
  } finally {
    await client.query("reset role");
    client.release();
  }
});

test("public and Supabase client roles cannot access governance records or RPC", async () => {
  const client = await db.pool.connect();
  try {
    for (const role of ["anon", "authenticated"]) {
      await client.query(`set role ${role}`);
      for (const table of ["hq_privacy_requests", "hq_audit_log", "hq_retention_policies"]) {
        await assert.rejects(client.query(`select * from public.${table}`), /permission denied/);
      }
      await assert.rejects(client.query("select public.hq_governance_change('sandbox', 'x', 'retention.update', 'analytics', '90')"), /permission denied/);
    }
  } finally {
    await client.query("reset role");
    client.release();
  }
});

test("visitor aggregates distinguish returning browsers, unidentified sessions, and active sessions", async () => {
  const visitor = randomUUID();
  const start = async (browser) => (await db.sql(
    "select public.tc_visitor_start_identified('local',null,$1,'/tickets','reverie-and-ember','Direct / unattributed','','','','','','',$2) as id",
    [randomUUID(), browser],
  ))[0].id;
  const past = await start(visitor);
  await db.sql("update public.tc_visitor_sessions set seen_at = now() - interval '3 hours', started_at = now() - interval '3 hours' where id = $1", [past]);
  await start(visitor);
  await start(null);
  const data = (await db.sql("select public.tc_visitor_identified_report('local','reverie-and-ember',current_date-1,current_date+1) as report"))[0].report;
  assert.equal(data.sessions, 3);
  assert.equal(data.identified_sessions, 2);
  assert.equal(data.unique_visitors, 1);
  assert.equal(data.returning_visitors, 1);
  assert.equal(data.active_sessions, 2);
  assert.doesNotMatch(JSON.stringify(data), new RegExp(visitor));
});
