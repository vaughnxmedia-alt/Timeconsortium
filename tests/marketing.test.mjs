import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID, scryptSync } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { bearerMatches, messageContent, recipientMap, utcSchedule, verifiedDeliveryEvent } from "../src/lib/marketing/core.mjs";
import { startDatabase } from "./harness.mjs";

test("marketing keys normalize, deduplicate, and partition verified addresses", () => {
  const addresses = [" STAFF@example.test ", "staff@example.test", "invalid address", ""];
  const live = recipientMap(addresses, "production", "test-key-not-for-deploy");
  const sandbox = recipientMap(addresses, "sandbox", "test-key-not-for-deploy");
  assert.deepEqual([...live.values()], ["staff@example.test"]);
  const [key] = live.keys();
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(sandbox.has(key), false);
  assert.throws(() => recipientMap(null, "sandbox", "fixture"), /Audience unavailable/);
});

test("staff test content has no campaign unsubscribe token and campaign copy is escaped", () => {
  const url = "https://example.test/api/marketing/unsubscribe/66bd996f-15de-4bb3-b9e3-2938cda79b40";
  const testMessage = messageContent("<tag> & alpha", { eventName: "A & B", unsubscribe: "", senderAddress: "" });
  assert.equal(testMessage.headers, undefined);
  assert.equal(testMessage.html.includes("<tag>"), false);
  assert.match(testMessage.html, /&lt;tag&gt; &amp; alpha/);
  assert.match(testMessage.text, /Staff test only/);
  const campaign = messageContent("Hello", { eventName: "A & B", unsubscribe: url, senderAddress: "1 Test Street" });
  assert.deepEqual(campaign.headers, { "List-Unsubscribe": `<${url}>` });
  assert.ok(campaign.text.includes(url));
  assert.ok(campaign.html.includes("1 Test Street"));
});

test("schedule requires a real future UTC time and cron requires the configured bearer", () => {
  const now = Date.parse("2030-01-01T10:00:00Z");
  assert.equal(utcSchedule("2030-02-01T12:15", now), "2030-02-01T12:15:00.000Z");
  for (const raw of ["2030-02-30T12:15", "2030-01-01T09:00", "2030-02-01T12:15-05:00", ""]) assert.equal(utcSchedule(raw, now), null);
  assert.equal(bearerMatches("Bearer changeme", "changeme"), false);
  assert.equal(bearerMatches("Bearer fixture-secret-1234", "fixture-secret-1234"), true);
  assert.equal(bearerMatches("Bearer fixture-secret-1235", "fixture-secret-1234"), false);
});

test("Resend verification uses signed raw bytes and returns only allowlisted event metadata", () => {
  const deliveryId = randomUUID();
  const providerId = randomUUID();
  const at = new Date().toISOString();
  const payload = JSON.stringify({
    type: "email.bounced", created_at: at,
    data: { email_id: providerId, to: ["private-recipient@example.test"], bounce: { type: "Permanent" }, tags: { hq_marketing_delivery: deliveryId } },
  });
  const key = Buffer.from("local signing fixture with enough bytes");
  const secret = `whsec_${key.toString("base64")}`;
  const makeHeaders = (epoch) => {
    const sig = createHmac("sha256", key).update(`msg_marketing_fixture.${epoch}.${payload}`).digest("base64");
    return new Headers({ "svix-id": "msg_marketing_fixture", "svix-timestamp": String(epoch), "svix-signature": `v1,${sig}` });
  };
  const now = Math.floor(Date.now() / 1000);
  const headers = makeHeaders(now);
  assert.deepEqual(verifiedDeliveryEvent(payload, headers, secret), {
    id: "msg_marketing_fixture", kind: "bounced", delivery: deliveryId, provider: providerId, at, hard: true,
  });
  assert.throws(() => verifiedDeliveryEvent(payload + " ", headers, secret));
  assert.throws(() => verifiedDeliveryEvent(payload, makeHeaders(now - 3600), secret));
  assert.throws(() => verifiedDeliveryEvent(payload, new Headers(), secret));
});

test("staff actions reject unauthenticated requests and require mailbox proof tied to the current address", async () => {
  const root = process.cwd();
  const fixture = await mkdtemp(join(tmpdir(), "tc-marketing-staff-"));
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, watch: null, hmr: false }, appType: "custom" });
  const env = ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"].map((key) => [key, process.env[key]]);
  try {
    process.chdir(fixture);
    for (const [key] of env) delete process.env[key];
    const now = new Date();
    const tokenHash = createHash("sha256").update("password-session-fixture").digest("hex");
    const passwordHash = `scrypt:fixture-salt:${scryptSync("fixture-password", "fixture-salt", 32).toString("hex")}`;
    await mkdir("data/private", { recursive: true });
    await writeFile("data/private/staff.json", JSON.stringify({
      members: [{ id: "fixture-member", email: "fixture@example.test", status: "active", role: "member", passwordHash }],
      sessions: [{ id: "fixture-session", memberId: "fixture-member", tokenHash, createdAt: now.toISOString(), expiresAt: new Date(+now + 3600000).toISOString() }],
      links: [],
    }));
    const staff = await vite.ssrLoadModule("/src/lib/backend/staff.ts");
    const handler = await vite.ssrLoadModule("/src/pages/api/marketing/staff.ts");
    const jar = (session) => ({
      session,
      get() { return this.session ? { value: this.session } : undefined; },
      set(_name, sessionValue) { this.session = sessionValue; },
    });
    const url = new URL("https://staff.example.test/api/marketing/staff");
    const post = (cookies, action, origin = url.origin) => handler.POST({
      request: new Request(url, { method: "POST", headers: { origin }, body: new URLSearchParams({ intent: action }) }), url, cookies,
    });
    assert.equal((await post(jar(), "save")).status, 401);
    const cookies = jar("password-session-fixture");
    assert.equal((await post(cookies, "schedule")).status, 403);
    assert.equal((await post(cookies, "save", "https://other.example.test")).status, 403);
    assert.equal(await staff.verifiedStaffEmail(cookies, await staff.isStaff(cookies)), null);
    let token;
    await staff.requestStaffSignIn("fixture@example.test", url.origin, async (link) => {
      assert.equal(link.email, "fixture@example.test");
      token = new URL(link.url).searchParams.get("token");
      return true;
    });
    assert.ok(token);
    assert.equal(await staff.openStaffEntry(token, cookies), "ready");
    assert.equal(await staff.verifiedStaffEmail(cookies, await staff.isStaff(cookies)), "fixture@example.test");
    assert.equal((await staff.updateStaffAccount(cookies, {
      email: "changed@example.test", currentPassword: "fixture-password", password: "", confirm: "", photo: null, removePhoto: false,
    })).ok, true);
    assert.equal(await staff.verifiedStaffEmail(cookies, await staff.isStaff(cookies)), null);
    assert.equal(await staff.openStaffEntry(token, cookies), false);
  } finally {
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    process.chdir(root);
    await vite.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

let db;
before(async () => { db = await startDatabase(); });
after(async () => { await db?.stop(); });

async function asRole(role, sql, args = []) {
  const client = await db.pool.connect();
  try {
    await client.query(`set role ${role}`);
    return (await client.query(sql, args)).rows;
  } finally {
    await client.query("reset role");
    client.release();
  }
}

async function fn(operation, ...args) {
  const params = args.map((_, index) => `$${index + 1}`).join(", ");
  const rows = await asRole("service_role", `select public.hq_marketing_${operation}(${params}) as result`, args);
  return rows.map(({ result }) => result)[0];
}

async function change({
  env = "production", event = "event-one", action = "save", id = null, version = null,
  name = "Test campaign", subject = "Test subject", body = "Test body", segment = "email-opt-ins", scheduled = null,
} = {}) {
  return fn("campaign_change", env, event, event, "fixture-staff", action, id, version, name, subject, body, segment, scheduled);
}

test("marketing tables and RPCs are inaccessible to browser roles", async () => {
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(() => asRole(role, "select address_key from public.hq_marketing_deliveries"), { code: "42501" });
    await assert.rejects(() => asRole(role, "select public.hq_marketing_unsubscribe($1, $2)", ["production", randomUUID()]), { code: "42501" });
    await assert.rejects(() => asRole(role, "select * from public.hq_marketing_report('production', null)"), { code: "42501" });
  }
  const controls = await asRole("service_role", "select environment, paused from public.hq_marketing_controls order by environment");
  assert.deepEqual(controls, [{ environment: "production", paused: true }, { environment: "sandbox", paused: true }]);
});

test("templates are versioned and reject stale edits or other environments", async () => {
  const id = await fn("template_save", "production", "fixture-staff", null, null, "Invite", "Subject v1", "Body v1");
  assert.ok(id);
  assert.equal(await fn("template_save", "production", "fixture-staff", id, 1, null, "Subject v2", "Body v2"), id);
  assert.equal(await fn("template_save", "production", "fixture-staff", id, 1, null, "Stale", "Stale"), null);
  assert.equal(await fn("template_save", "sandbox", "fixture-staff", id, 2, null, "Other lane", "Other lane"), null);
  assert.deepEqual(await db.sql("select version, subject from public.hq_marketing_template_versions where template_id = $1 order by version", [id]), [
    { version: 1, subject: "Subject v1" }, { version: 2, subject: "Subject v2" },
  ]);
  await assert.rejects(() => asRole("service_role", "update public.hq_marketing_template_versions set subject = 'edited'"), { code: "42501" });
});

test("campaign claims, consent rechecks, suppression, delivery tracking and aggregate reports", async () => {
  const id = await change();
  const sandboxId = await change({ env: "sandbox" });
  const scheduled = new Date(Date.now() + 600_000).toISOString();
  assert.equal(await change({ id, event: "event-two", version: 1 }), null);
  assert.equal(await change({ id, version: 1, action: "schedule", segment: "ticket-buyers", scheduled }), null);
  assert.equal(await change({ id: sandboxId, env: "sandbox", version: 1, action: "schedule", scheduled }), null);
  assert.equal(await change({ id, version: 1, action: "schedule", scheduled }), id);
  assert.equal(await change({ id, version: 2 }), null);
  await db.sql("update public.hq_marketing_campaigns set next_at = now() where id = $1", [id]);
  assert.equal(await fn("claim", "production"), undefined);
  await fn("control", "production", "fixture-staff", false);
  const claims = await Promise.all([
    asRole("service_role", "select * from public.hq_marketing_claim('production')"),
    asRole("service_role", "select * from public.hq_marketing_claim('production')"),
  ]);
  assert.equal(claims.flat().length, 1);
  const [claim] = claims.flat();
  assert.equal(claim.id, id);
  assert.equal(await fn("snapshot", id, randomUUID(), ["a".repeat(64)]), false);
  assert.equal(await fn("snapshot", id, claim.lease_id, "{"+ ["a", "b", "c", "d"].map((char) => char.repeat(64)).join(",") +"}"), true);
  const [withdrawn, bounced, optedOut, expired] = await db.sql(
    "select id, address_key, unsubscribe_token from public.hq_marketing_deliveries where campaign_id = $1 order by address_key", [id],
  );
  assert.equal(await fn("prepare", id, claim.lease_id, withdrawn.id, false), false);
  assert.equal(await fn("unsubscribe", "production", optedOut.unsubscribe_token), false);
  assert.equal(await fn("prepare", id, claim.lease_id, optedOut.id, true), true);
  assert.equal(await fn("unsubscribe", "sandbox", optedOut.unsubscribe_token), false);
  assert.equal(await fn("unsubscribe", "production", optedOut.unsubscribe_token), true);
  assert.equal(await fn("unsubscribe", "production", optedOut.unsubscribe_token), true);

  await fn("control", "production", "fixture-staff", true);
  assert.equal(await fn("prepare", id, claim.lease_id, bounced.id, true), false);
  await fn("control", "production", "fixture-staff", false);
  assert.equal(await fn("prepare", id, claim.lease_id, bounced.id, true), true);
  const provider = randomUUID();
  const now = new Date().toISOString();
  assert.equal(await fn("webhook", "sandbox", "message", bounced.id, provider, "delivered", now, false), false);
  assert.equal(await fn("webhook", "production", "message", bounced.id, provider, "delivered", now, false), true);
  assert.equal(await fn("webhook", "production", "message", bounced.id, provider, "bounced", now, true), true);
  assert.equal((await db.sql("select reason from public.hq_marketing_email_blocks where address_key = $1", [bounced.address_key])).length, 0);
  assert.equal(await fn("webhook", "production", "message2", bounced.id, provider, "bounced", now, true), true);
  assert.equal(await fn("webhook", "production", "message3", bounced.id, randomUUID(), "clicked", now, false), false);
  assert.equal((await db.sql("select reason from public.hq_marketing_email_blocks where address_key = $1", [bounced.address_key]))[0].reason, "hard_bounce");

  assert.equal(await fn("prepare", id, claim.lease_id, expired.id, true), true);
  await db.sql("update public.hq_marketing_deliveries set retry_at = now(), first_attempt_at = now() - interval '24 hours' where id = $1", [expired.id]);
  assert.equal(await fn("prepare", id, claim.lease_id, expired.id, true), false);
  await db.sql("update public.hq_marketing_deliveries set retry_at = now() where id = $1", [optedOut.id]);
  assert.equal(await fn("prepare", id, claim.lease_id, optedOut.id, true), false);
  await fn("finish", id, claim.lease_id, null);
  const [report] = await asRole("service_role", "select * from public.hq_marketing_report('production', 'event-one') where id = $1", [id]);
  assert.equal(report.status, "complete");
  assert.deepEqual({ accepted: report.accepted, bounced: report.bounced, delivered: report.delivered, skipped: report.skipped, unknown: report.unknown, unsubscribed: report.unsubscribed },
    { accepted: "1", bounced: "1", delivered: "1", skipped: "1", unknown: "2", unsubscribed: "1" });
  assert.equal(await fn("report", "production", "event-two"), undefined);
});

test("cancellation prevents new handoffs, and even failed staff tests are rate limited", async () => {
  const id = await change({ event: "event-two" });
  assert.equal(await fn("test_allow", "production", "fixture-staff", id), true);
  assert.equal(await fn("test_allow", "production", "fixture-staff", id), false);
  assert.equal(await fn("test_allow", "production", "fixture-staff", null), true);
  assert.equal(await fn("test_allow", "production", "fixture-staff", null), false);
  await fn("control", "production", "fixture-staff", false);
  await change({ id, event: "event-two", action: "schedule", version: 1, scheduled: new Date(Date.now() + 600_000).toISOString() });
  await db.sql("update public.hq_marketing_campaigns set next_at = now() where id = $1", [id]);
  const [claim] = await asRole("service_role", "select * from public.hq_marketing_claim('production')");
  await fn("snapshot", id, claim.lease_id, `{${"f".repeat(64)}}`);
  const [delivery] = await db.sql("select id from public.hq_marketing_deliveries where campaign_id = $1", [id]);
  assert.equal(await change({ id, event: "event-two", action: "cancel", version: 2 }), id);
  assert.equal(await fn("prepare", id, claim.lease_id, delivery.id, true), false);
  assert.equal((await db.sql("select state from public.hq_marketing_deliveries where id = $1", [delivery.id]))[0].state, "skipped");
});
