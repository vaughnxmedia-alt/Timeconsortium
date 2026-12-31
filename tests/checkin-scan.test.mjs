import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { handheldDevice, phoneE164, phoneLast4, scanLink, smsCompose } from "../src/lib/hq/scan-link.mjs";
import { startDatabase } from "./harness.mjs";

test("scanner links normalize phones and distinguish handheld devices", () => {
  assert.equal(phoneE164("(409) 555-0100"), "+14095550100");
  assert.equal(phoneE164("1-409-555-0100"), "+14095550100");
  assert.equal(phoneE164("+44 7700 900123"), "+447700900123");
  assert.equal(phoneE164("123"), "");
  assert.equal(phoneLast4("+14095550100"), "0100");
  assert.equal(handheldDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5, true), true);
  assert.equal(handheldDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, false), false);
  const link = scanLink("https://www.timelessconsortium.com", "a".repeat(64));
  assert.match(link, /\/staff\/tickets\/check-in\/scan\?token=a{64}$/);
  assert.match(smsCompose("+14095550100", link), /^sms:\+14095550100\?&body=/);
});

test("scan sessions stay environment-scoped and expire from public roles", async (t) => {
  const db = await startDatabase();
  t.after(() => db.stop());
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  const asRole = async (role, query, args) => {
    const client = await db.pool.connect();
    try {
      await client.query(`set role ${role}`);
      return (await client.query(query, args)).rows[0]?.value;
    } finally {
      await client.query("reset role").catch(() => {});
      client.release();
    }
  };
  await assert.rejects(asRole("anon", "select public.ticketing_scan_open('sandbox',$1,'0100','desk@example.com',3600) as value", [hash]), /permission denied/);
  const id = await asRole("service_role", "select public.ticketing_scan_open('sandbox',$1,'0100','desk@example.com',3600) as value", [hash]);
  assert.match(id, /^[0-9a-f-]{36}$/);
  const found = await asRole("service_role", "select public.ticketing_scan_lookup('sandbox',$1) as value", [hash]);
  assert.equal(found.actor, "desk@example.com");
  assert.equal(await asRole("service_role", "select public.ticketing_scan_lookup('production',$1) as value", [hash]), null);
  assert.equal(await asRole("service_role", "select public.ticketing_scan_note('sandbox',$1,$2::jsonb) as value", [hash, JSON.stringify({ result: "checked_in", guest: "Ada Guest" })]), true);
  const status = await asRole("service_role", "select public.ticketing_scan_status('sandbox',$1) as value", [id]);
  assert.equal(status.last_result.result, "checked_in");
  assert.equal(status.phone_last4, "0100");
});
