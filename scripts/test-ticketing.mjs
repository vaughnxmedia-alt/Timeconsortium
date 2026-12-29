import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { pathToFileURL } from "node:url";

export async function runTicketingTests(pool) {
  const query = (sql, args = []) => args.length ? pool.query(sql, args) :
    (pool.exec ? pool.exec(sql).then((items) => items.at(-1)) : pool.query(sql));
  const one = async (sql, args = []) => (await query(sql, args)).rows[0];
  const createRoles = `do $$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;`;

  const schema = await one("select to_regclass('public.box_office_events') as existing");
  assert.equal(schema.existing, null, "Use an empty test database");
  await query(createRoles);
  const migration = await readFile(new URL("../supabase/migrations/20261229000000_ticketing_inventory.sql", import.meta.url), "utf8");
  await query(migration);
  const event = await one("select * from box_office_events where slug = 'reverie-and-ember'");
  const eventId = event.id;
  const offers = async () => (await query("select * from box_office_offers($1)", [eventId])).rows;
  const select = async (slug) => (await offers()).find((item) => item.category_slug === slug);
  assert.equal((await select("general")).status, "closed");
  assert.equal((await one("select sum(price_cents * inventory)::int as gross from box_office_releases")).gross, 1272500);
  const denied = await one("select has_function_privilege('anon', 'public.box_office_start_payment(uuid)', 'execute') as access");
  assert.equal(denied.access, false);
  for (let i = 0; i < 9; i++) {
    const hit = await one("select box_office_rate_limit('reserve',$1) as allowed", ["a".repeat(64)]);
    assert.equal(hit.allowed, i < 8);
  }

  await query(`update box_office_events set sales_enabled = true, capacity = 212, approval_at = now(),
    starts_at = now() + interval '30 days', tax_basis_points = 825, customer_fee_per_ticket_cents = 100,
    checkout_terms = 'Test terms', refund_policy = 'Test policy', arrival_instructions = 'Test instructions'
    where id = $1`, [eventId]);
  const reserve = async (offer, quantity, extra = {}) => one(
    "select * from box_office_reserve($1, $2, $3, $4::text[], $5::jsonb)",
    [eventId, offer.category_id, offer.release_id, Array.from({ length: quantity }, (_, i) => `Attendee ${i + 1}`),
      JSON.stringify({ first_name: "Test", last_name: "Guest", email: "guest@example.test", phone: "5550100000",
        accepted_terms: "Test terms", ...extra })],
  );
  const start = async (order) => one("select * from box_office_start_payment($1)", [order.access_token]);
  const settle = async (order, status, total = order.quantity * order.unit_cents + order.tax_cents + order.customer_fee_cents) => (
    await one("select box_office_settle($1,$2,$3,$4,'USD') as applied", [order.id, `square-${order.id}`, status, total])
  ).applied;
  const pay = async (order) => { await start(order); assert.equal(await settle(order, "COMPLETED"), true); };

  const early = await select("general");
  const vip = await select("vip");
  assert.equal(early.unit_cents, 4000);
  assert.equal(vip.unit_cents, 8500);
  const abandoned = await reserve(vip, 2);
  assert.equal(abandoned.tax_cents, 1403);
  assert.equal(abandoned.customer_fee_cents, 200);
  await query("update box_office_orders set expires_at = now() - interval '1 second' where id = $1", [abandoned.id]);
  await assert.rejects(start(abandoned), /Reservation cannot be charged/);
  assert.equal((await select("vip")).available, 10);

  const failed = await reserve(vip, 1);
  await start(failed);
  assert.equal(await settle(failed, "FAILED"), true);
  assert.equal((await select("vip")).available, 10);
  assert.equal((await one("select count(*)::int as n from box_office_tickets where order_id = $1", [failed.id])).n, 0);

  for (let i = 0; i < 3; i++) await pay(await reserve(early, 8));
  const race = await Promise.allSettled([reserve(early, 1), reserve(early, 1)]);
  assert.equal(race.filter(({ status }) => status === "fulfilled").length, 1);
  const last = race.find(({ status }) => status === "fulfilled").value;
  assert.equal((await select("general")).status, "reserved");
  assert.equal((await select("general")).unit_cents, 4000);
  await start(last);
  await assert.rejects(start(last), /Reservation cannot be charged/);
  await assert.rejects(settle(last, "COMPLETED", 1), /Payment does not match reservation/);
  const duplicate = await Promise.all([settle(last, "COMPLETED"), settle(last, "COMPLETED")]);
  assert.deepEqual(duplicate.sort(), [false, true]);
  const regular = await select("general");
  assert.equal(regular.unit_cents, 5000);
  assert.equal(regular.available, 100);
  assert.equal((await select("vip")).unit_cents, 8500);
  await assert.rejects(reserve(early, 1), /Offer is no longer available/);

  const ticket = await one("select * from box_office_tickets where order_id = $1", [last.id]);
  assert.equal((await one("select count(*)::int as n from box_office_tickets where order_id = $1", [last.id])).n, 1);
  const scan = async (code) => (await one("select * from box_office_check_in($1,$2,'staff')", [eventId, code])).result;
  assert.equal(await scan("00000000-0000-0000-0000-000000000000"), "invalid");
  assert.deepEqual((await Promise.all([scan(ticket.qr_token), scan(ticket.qr_token)])).sort(), ["checked_in", "duplicate"]);
  await query("select box_office_record_refund($1,'refund-1',$2,'USD')", [`square-${last.id}`, last.quantity * last.unit_cents + last.tax_cents + last.customer_fee_cents]);
  assert.equal(await scan(ticket.qr_token), "refunded");
  assert.equal((await select("general")).unit_cents, 5000);

  await pay(await reserve(vip, 8));
  await pay(await reserve(vip, 2));
  assert.equal((await select("vip")).unit_cents, 10000);
  assert.equal((await select("general")).unit_cents, 5000);

  await query("select box_office_promotion($1,'GUEST',500,1,now() + interval '1 day','owner')", [eventId]);
  const discounted = await reserve(regular, 1, { promotion: "guest" });
  assert.equal(discounted.unit_cents, 4500);
  await assert.rejects(reserve(regular, 1, { promotion: "GUEST" }), /Promotion is unavailable/);
  await pay(discounted);
  for (let left = 99; left > 0; left -= 8) await pay(await reserve(regular, Math.min(left, 8)));

  const final = await select("general");
  assert.equal(final.unit_cents, 6500);
  const allocate = (kind, quantity) => query("select box_office_allocate($1,$2,$3,'Contact','contact@example.test',$4,'owner')",
    [eventId, final.category_id, kind, Array.from({ length: quantity }, () => "Allocated Attendee")]);
  await allocate("complimentary", 2);
  await allocate("sponsor", 2);
  await assert.rejects(allocate("sponsor", 21), /Invalid allocation/);
  for (let left = 25; left > 0; left -= 8) await pay(await reserve(final, Math.min(left, 8)));
  const sold = await select("general");
  assert.equal(sold.status, "sold_out");
  assert.equal(sold.available, 0);
  const join = (email) => query("select box_office_join_waitlist($1,$2,'Waiting Guest',$3,2)", [eventId, final.category_id, email]);
  await join("Guest@example.test");
  await join("guest@example.test");
  assert.equal((await one("select count(*)::int as n from box_office_waitlist")).n, 1);
  const batch = await one("select box_office_open_waitlist_batch($1,$2,2,'owner') as invites", [eventId, final.category_id]);
  assert.equal(batch.invites, 1);
  const invite = await one("select * from box_office_waitlist");
  const reopened = await select("general");
  assert.equal(reopened.unit_cents, 6500);
  await assert.rejects(reserve(reopened, 1, { invite: invite.invite_token, email: "wrong@example.test" }), /Waitlist opportunity expired/);
  const conversion = await reserve(reopened, 2, { invite: invite.invite_token });
  assert.equal(conversion.waitlist_id, invite.id);
  await pay(conversion);
  await assert.rejects(reserve(reopened, 1, { invite: invite.invite_token }), /Offer is no longer available/);
  const attendees = await query("select * from box_office_attendance($1)", [eventId]);
  assert.equal(attendees.rows.reduce((sum, row) => sum + Number(row.admissions), 0), 0);

  const soldRows = await one("select sum(quantity)::int as n from box_office_orders where state = 'paid' and kind = 'paid'");
  assert.equal(soldRows.n, 161);
  await query("update box_office_events set capacity = 165 where id = $1", [eventId]);
  await assert.rejects(allocate("sponsor", 1), /Venue capacity unavailable/);
  assert.equal((await select("vip")).status, "sold_out");
  assert.equal((await one("select count(*)::int as n from box_office_audit where action = 'check_in'")).n, 1);
  console.log("Ticketing integration tests passed: release progression, independent categories, concurrent holds, reservation expiry, payment failure and replay, refunds, promotions, allocations, QR check-in, waitlist conversion, capacity, and audit.");
}


if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const connectionString = process.env.TICKETING_TEST_DATABASE_URL;
  if (!connectionString) throw new Error("Set TICKETING_TEST_DATABASE_URL to an empty local PostgreSQL database.");
  const url = new URL(connectionString);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || !url.pathname.startsWith("/ticketing_test")) {
    throw new Error("Ticketing tests require a local database whose name starts with ticketing_test.");
  }
  const pool = new pg.Pool({ connectionString, max: 4 });
  try {
    await runTicketingTests(pool);
  } finally {
    await pool.end();
  }
}
