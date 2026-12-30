import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, test } from "node:test";
import { startDatabase } from "./harness.mjs";

let db;
const event = "reverie-and-ember";
before(async () => { db = await startDatabase(); });
after(() => db?.stop());

async function asRole(role, sql, params) {
  const client = await db.pool.connect();
  try {
    await client.query(`set role ${role}`);
    return (await client.query(sql, params)).rows[0]?.value;
  } finally {
    await client.query("reset role");
    client.release();
  }
}

const service = (sql, params) => asRole("service_role", sql, params);
const eligible = (environment, segment, scope = event) => service(
  "select public.hq_eligible_emails($1,$2,$3) as value", [environment, segment, scope],
);
const directory = (environment, scope = event, query = "", source = "", identity = "") => service(
  "select public.hq_audience_directory($1,$2,$3,$4,$5,50,0) as value",
  [environment, scope, query, source, identity],
);
const verifyContact = (environment, value, name, proof = "confirmed-link/token-id") => service(
  "select public.hq_resolve_verified_contact($1,'email',$2,$3,now(),$4) as value", [environment, value, name, proof],
);
const decision = (env, address, scope, value, evidence, age = "3 minutes") => db.sql(`
  insert into public.hq_marketing_permissions
    (environment, channel, normalized_value, event_slug, purpose, decision, evidence_ref, occurred_at)
  values ($1,'email',$2,$3,'promotional',$4,$5,now() - $6::interval)`,
  [env, address, scope, value, evidence, age],
);

test("legacy and admission waitlists stay separate, scoped, searchable, and not consent", async () => {
  await db.sql("insert into public.staff_events(id, slug, name, event_date, venue) values ('future-id','future-event','Future','2028-01-01','Future venue')");
  await db.sql("insert into public.ticket_list(id,created_at,email) values ('launch',now(),'same@example.com')");
  await db.sql(`insert into public.ticketing_waitlist(environment,category,name,email,quantity) values
    ('production','vip','Taylor One','same@example.com',2), ('production','ga','Taylor Two','same@example.com',1),
    ('sandbox','ga','Sandbox Record','sandbox@example.com',3)`);
  const waitlist = (env, scope, source) => service(
    "select public.hq_audience_waitlist($1,$2,'',$3,50,0) as value", [env, scope, source],
  );
  assert.equal((await waitlist("production", event, "")).total, 3);
  assert.equal((await waitlist("production", event, "vip")).rows[0].quantity, 2);
  assert.equal((await waitlist("sandbox", "all", "")).total, 1);
  assert.equal((await waitlist("sandbox", event, "launch_waitlist")).total, 0);
  assert.equal((await waitlist("production", "future-event", "")).total, 0);
  const list = await directory("production", event, "SAME");
  assert.equal(list.total, 3);
  assert.equal(new Set(list.rows.map((row) => row.id)).size, 3);
  assert.ok(list.rows.every((row) => row.identity === "unresolved" && !row.opted_in.length));
  assert.deepEqual(await eligible("production", "email-opt-ins"), []);
});

test("verified normalization is idempotent and does not infer a shared buyer's guest identity", async () => {
  await assert.rejects(verifyContact("sandbox", "invalid@example.com", "No proof", ""), /evidence required/);
  assert.equal((await directory("sandbox", "all", "no proof")).total, 0);
  const [buyer, repeated] = await Promise.all([
    verifyContact("sandbox", " Buyer@Example.COM ", "Casey Buyer"),
    verifyContact("sandbox", "buyer@example.com", "Casey Buyer"),
  ]);
  assert.equal(buyer, repeated);
  assert.notEqual(await verifyContact("production", "buyer@example.com", "Casey Buyer"), buyer);
  const namedGuest = await verifyContact("sandbox", "guest@example.com", "Jordan Guest");
  const [{ id: order }] = await db.sql(`insert into public.ticketing_orders(
    environment,reference,access_token,kind,status,category,release,quantity,unit_cents,total_cents,
    first_name,last_name,email,paid_at,expires_at
  ) values ('sandbox','TEST-AUDIENCE','audience-token','paid','paid','ga','early',2,4000,8000,
    'Casey','Buyer','buyer@example.com',now(),now()) returning id`);
  const [first, second] = await db.sql(`insert into public.ticketing_passes(environment,order_id,position,code,status,checked_in_at)
    values ('sandbox',$1,1,'AUD01','checked_in',now()), ('sandbox',$1,2,'AUD02','checked_in',now()) returning id`, [order]);
  // Verification alone does not connect even an exact matching snapshot address.
  assert.equal((await directory("sandbox", event, "Casey", "", "unresolved")).rows[0].email, "buyer@example.com");
  await db.sql(`insert into public.hq_contact_source_links
    (environment,event_slug,source,source_id,contact_id,evidence_ref) values
    ('sandbox',$1,'online_order',$2,$3,'buyer-session-proof'),
    ('sandbox',$1,'ticket_pass',$4,$5,'independent-holder-proof')`, [event, order, buyer, second.id, namedGuest]);
  const records = (await directory("sandbox", event)).rows;
  assert.equal(records.find((row) => row.id === buyer).memberships[0].source, "online_order");
  assert.equal(records.find((row) => row.id === namedGuest).memberships[0].source, "ticket_pass");
  assert.equal(records.find((row) => row.id === namedGuest).email, "guest@example.com");
  assert.equal(records.find((row) => row.id === namedGuest).memberships[0].attended, true);
  assert.equal((await db.sql("select code from public.ticketing_passes where id=$1", [first.id]))[0].code, "AUD01");
  assert.deepEqual(await eligible("sandbox", "attended"), []);
  await decision("sandbox", "guest@example.com", event, "opt_in", "guest-checkbox-confirmation");
  assert.deepEqual(await eligible("sandbox", "attended"), ["guest@example.com"]);
  assert.deepEqual(await eligible("sandbox", "attended", "all"), []);
  assert.deepEqual(await eligible("sandbox", "ticket-buyers"), []);
});

test("global and event permission require explicit evidence and current eligibility", async () => {
  await verifyContact("sandbox", "future@example.com", "Future Contact");
  await verifyContact("sandbox", "future-only@example.com", "Future Only");
  await decision("sandbox", "future@example.com", "all", "opt_in", "org-form-v1");
  await decision("sandbox", "future-only@example.com", "future-event", "opt_in", "future-form-v1");
  assert.deepEqual(await eligible("sandbox", "email-opt-ins", "future-event"), ["future-only@example.com"]);
  assert.deepEqual(await eligible("sandbox", "email-opt-ins", "all"), ["future@example.com"]);
  assert.deepEqual(await eligible("production", "email-opt-ins", "all"), []);
  assert.deepEqual(await eligible("sandbox", "email-opt-ins", "unknown-event"), []);
  await decision("sandbox", "future-only@example.com", "future-event", "opt_out", "future-withdrawal", "1 minute");
  assert.deepEqual(await eligible("sandbox", "email-opt-ins", "future-event"), []);
  await decision("sandbox", "future@example.com", "all", "opt_out", "org-withdrawal", "1 minute");
  assert.deepEqual(await eligible("sandbox", "email-opt-ins", "all"), []);
});

test("suppression uses Marketing's environment-scoped block ledger and fails closed without its key", async () => {
  const key = createHmac("sha256", "synthetic-address-key").update("marketing-email:sandbox:guest@example.com").digest("hex");
  const other = "a".repeat(64);
  await db.sql(`insert into public.hq_marketing_email_blocks(environment,address_key,reason)
    values ('sandbox',$1,'unsubscribe'), ('production',$2,'complaint')`, [key, other]);
  const unsuppressed = (env, configured) => service(
    "select public.hq_audience_unsuppressed($1,$2,$3) as value", [env, [key, other], configured],
  );
  assert.deepEqual(await unsuppressed("sandbox", true), [other]);
  assert.deepEqual(await unsuppressed("production", true), [key]);
  await assert.rejects(unsuppressed("sandbox", false), /suppression key unavailable/);
});

test("client roles cannot read CRM or invoke service RPCs; permission evidence is append-only", async () => {
  for (const role of ["anon", "authenticated"]) {
    await assert.rejects(asRole(role, "select count(*) from public.hq_audience_memberships"), /permission denied/);
    await assert.rejects(asRole(role, "select public.hq_eligible_emails('sandbox','email-opt-ins','all')"), /permission denied/);
    await assert.rejects(asRole(role, "select * from public.hq_marketing_permissions"), /permission denied/);
  }
  await assert.rejects(service("delete from public.hq_marketing_permissions"), /permission denied/);
});
