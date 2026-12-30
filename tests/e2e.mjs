// End-to-end check of the ticketing flow against a local Postgres and stand-in
// Square and Resend servers. Run with --serve to keep it up for browser testing.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startDatabase } from "./harness.mjs";

// Build a small app fixture without copying .env or touching developer staff data.
const project = fileURLToPath(new URL("../", import.meta.url));
const fixture = mkdtempSync(join(tmpdir(), "tc-e2e-"));
for (const file of ["astro.config.mjs", "tsconfig.json", "package.json", "src"]) {
  cpSync(join(project, file), join(fixture, file), {
    recursive: true,
    filter: (path) => !path.split("/").at(-1).startsWith("._"),
  });
}
for (const directory of ["node_modules", "public"]) symlinkSync(join(project, directory), join(fixture, directory), "dir");
const serve = process.argv.includes("--serve");
const hqOnly = process.argv.includes("--hq-only");
const port = Number(process.env.E2E_PORT ?? 4391);
const mockPort = port + 1;
if (!Number.isInteger(port) || port < 1024 || mockPort > 65535) throw new Error("E2E_PORT must allow two adjacent non-privileged ports.");
const base = `http://127.0.0.1:${port}`;
const hookUrl = "https://example.test/api/square-webhook";
const hookKey = "local-hook-key";
const db = await startDatabase();

const payments = new Map();
const byKey = new Map();
const refunds = new Map();
const mail = [];
const mode = { lose: false, refundStatus: "COMPLETED", mailDown: false };

const fakeSdk = `window.Square={payments(){return{async card(){let s;return{async attach(sel){s=document.createElement('select');s.id='fake-card';s.innerHTML='<option value="cnon:card-nonce-ok">Approved test card</option><option value="cnon:card-nonce-declined">Declined test card</option>';document.querySelector(sel).append(s)},async tokenize(){return{status:'OK',token:s.value}}}}}}};`;

const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const url = new URL(req.url, "http://x");
  const path = url.pathname;
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };
  try {
    if (path.startsWith("/rest/v1/rpc/ticketing_")) return send(200, await db.rpc(path.split("ticketing_")[1], body));
    if (path === "/rest/v1/rpc/hq_audience_directory" || path === "/rest/v1/rpc/hq_audience_waitlist") {
      const directory = path.endsWith("_directory");
      const args = [body.p_env, body.p_event, body.p_query, body.p_source];
      if (directory) args.push(body.p_identity);
      args.push(body.p_limit, body.p_offset);
      const [{ result }] = await db.sql(`select public.hq_audience_${directory ? "directory" : "waitlist"}(${args.map((_, i) => `$${i + 1}`).join(",")}) as result`, args);
      return send(200, result);
    }
    if (path === "/rest/v1/hq_audience_export_audit" && req.method === "POST") {
      await db.sql("insert into public.hq_audience_export_audit(environment,event_slug,actor_id,row_count) values ($1,$2,$3,$4)",
        [body.environment, body.event_slug, body.actor_id, body.row_count]);
      return res.writeHead(201).end();
    }
    if (path === "/v1/square.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(fakeSdk);
    if (path === "/domains") return send(200, { data: [{ name: "timelessconsortium.com", status: "verified" }] });
    if (path === "/last-email" && mail.length) {
      const m = mail.at(-1);
      let html = m.html;
      for (const a of m.attachments ?? []) html = html.replaceAll(`cid:${a.content_id}`, `data:image/png;base64,${a.content}`);
      return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
    }
    if (path === "/emails") {
      if (mode.mailDown) return send(500, { name: "application_error", message: "down", statusCode: 500 });
      mail.push(body);
      return send(200, { id: `m${mail.length}` });
    }
    if (path.startsWith("/v2/locations/")) return send(200, { location: { status: "ACTIVE", currency: "USD", capabilities: ["CREDIT_CARD_PROCESSING"] } });
    if (path === "/v2/webhooks/subscriptions") return send(200, { subscriptions: [{ enabled: true, notification_url: hookUrl, event_types: ["payment.created", "payment.updated", "refund.created", "refund.updated"] }] });
    if (path === "/v2/payments" && req.method === "GET") return send(200, { payments: mode.hide ? [] : [...payments.values()] });
    if (path === "/v2/payments") {
      if (byKey.has(body.idempotency_key)) return send(200, { payment: byKey.get(body.idempotency_key) });
      if (body.source_id !== "cnon:card-nonce-ok") return send(400, { errors: [{ category: "PAYMENT_METHOD_ERROR", code: "GENERIC_DECLINE" }] });
      const payment = { id: `P${randomUUID().slice(0, 8)}`, status: "COMPLETED", order_id: "O1", ...body };
      payments.set(payment.id, payment);
      byKey.set(body.idempotency_key, payment);
      if (mode.lose) return send(500, { errors: [{ category: "API_ERROR", code: "INTERNAL_SERVER_ERROR" }] });
      return send(200, { payment });
    }
    if (path.startsWith("/v2/payments/")) return send(200, { payment: payments.get(path.split("/")[3]) });
    if (path === "/v2/refunds") {
      const refund = { id: `R${randomUUID().slice(0, 8)}`, status: mode.refundStatus, ...body };
      refunds.set(refund.id, refund);
      return send(200, { refund });
    }
    if (path.startsWith("/v2/refunds/")) return send(200, { refund: refunds.get(path.split("/")[3]) });
    send(404, {});
  } catch (error) {
    send(400, { message: error.message });
  }
});
await new Promise((r) => server.listen(mockPort, "127.0.0.1", r));
const mock = `http://127.0.0.1:${mockPort}`;

execFileSync("node", [join(project, "scripts/create-staff-owner.mjs"), "--file", "owner@example.com"], { cwd: fixture });
writeFileSync(join(fixture, "data/private/events.json"), JSON.stringify({ events: [{
  id: "future", slug: "future-event", name: "Future Event", dateISO: "2028-01-01",
  dateLabel: "January 1, 2028", venue: "Future Venue", builtin: false,
}] }));
const app = spawn("node_modules/.bin/astro", ["dev", "--host", "127.0.0.1", "--port", String(port)], {
  cwd: fixture,
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    ...process.env, VERCEL: "", VERCEL_ENV: "", SUPABASE_URL: "", SUPABASE_SECRET_KEY: "",
    TICKETING_LOCAL_DB_URL: mock, TICKETING_LOCAL_SQUARE_URL: mock, TICKETING_LOCAL_PREVIEW: "true", TICKETS_SITE_URL: base,
    RESEND_BASE_URL: mock, RESEND_API_KEY: "re_local", RESEND_FROM_WELCOME: "Timeless Consortium <welcome@timelessconsortium.com>",
    RESEND_FROM_OFFICE: "Timeless Consortium <office@timelessconsortium.com>", TICKETS_TEST_INBOX: "qa@example.com",
    SQUARE_ENVIRONMENT: "sandbox", SQUARE_APPLICATION_ID: "sandbox-sq0idb-local", SQUARE_ACCESS_TOKEN: "local", SQUARE_LOCATION_ID: "LOC",
    SQUARE_WEBHOOK_SIGNATURE_KEY: hookKey, SQUARE_WEBHOOK_NOTIFICATION_URL: hookUrl, CRON_SECRET: "local-cron-secret-value",
  },
});
const shutdown = async (code) => {
  app.kill();
  server.close();
  await db.stop();
  rmSync(fixture, { recursive: true, force: true });
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

function client() {
  const jar = new Map();
  const go = async (path, init = {}) => {
    const res = await fetch(base + path, { redirect: "manual", ...init, headers: { origin: base, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...init.headers } });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  return {
    jar,
    get: go,
    html: async (path) => (await go(path)).text(),
    post: async (path, data) => {
      const res = await go(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
      return { http: res.status, ...(await res.json()) };
    },
    form: async (path, data) => {
      const res = await go(path, { method: "POST", body: new URLSearchParams(data) });
      return res.headers.get("location") ?? "";
    },
  };
}
const hook = (event, key = hookKey) => {
  const body = JSON.stringify(event);
  return fetch(`${base}/api/square-webhook`, { method: "POST", body, headers: { "content-type": "application/json", "x-square-hmacsha256-signature": createHmac("sha256", key).update(hookUrl + body).digest("base64") } });
};

try {
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/tickets/status`).then((r) => r.ok, () => false)) break;
    if (i > 120) throw new Error("Dev server did not start");
    await new Promise((r) => setTimeout(r, 500));
  }
  if (serve) {
    console.log(`Serving ${base}/tickets  staff owner@example.com`);
    await new Promise(() => {});
  }
  const terms = (await db.rpc("state", { p_env: "sandbox" })).settings.checkout_terms;
  const order = (over = {}) => ({ category: "ga", release: "early", unitCents: 4000, quantity: 2, firstName: "Ada", lastName: "Guest", email: `${randomUUID().slice(0, 6)}@example.com`, phone: "409-555-0100", acceptTerms: true, terms, requestKey: randomUUID(), ...over });
  const step = (name) => console.log(`ok ${name}`);

  const buyer = client();
  assert.match(await buyer.html("/"), /href="\/tickets"/);
  const shop = await buyer.html("/tickets");
  assert.ok(shop.includes("$40") && shop.includes("$85") && !shop.includes("$50") && !shop.includes("$65"));
  step("only current prices are shown");

  assert.equal((await buyer.post("/api/tickets/reserve", order({ unitCents: 100 }))).code, "price_changed");
  assert.equal((await buyer.post("/api/tickets/reserve", order({ quantity: "2" }))).ok, false);
  assert.equal((await buyer.post("/api/tickets/reserve", order({ acceptTerms: false }))).ok, false);
  assert.ok((await buyer.post("/api/tickets/reserve", order())).ok);
  const token = buyer.jar.get("tc_ticket_hold");
  assert.equal((await buyer.get(`/tickets/order/${token}`)).status, 404);
  assert.match(await buyer.html("/tickets/checkout"), /Pay \$80/);
  step("server validates price and withholds tickets before payment");

  const results = await Promise.all([1, 2, 3].map(() => buyer.post("/api/tickets/pay", { source: "cnon:card-nonce-ok" })));
  assert.ok(results.every((r) => r.ok));
  assert.equal(payments.size, 1);
  assert.equal([...payments.values()][0].amount_money.amount, 8000);
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].to].flat(), ["qa@example.com"]);
  assert.equal(mail[0].attachments.length, 2);
  assert.ok(mail[0].attachments[0].content_id);
  const receipt = await buyer.html(`/tickets/order/${token}`);
  assert.equal(receipt.match(/data:image\/png;base64/g).length, 2);
  step("one charge, one email, two QR tickets");

  async function reconcilePayments() {
    const other = client();
    await other.post("/api/tickets/reserve", order());
    assert.equal((await other.post("/api/tickets/pay", { source: "cnon:card-nonce-declined" })).status, "failed");
    assert.match(await other.html("/tickets/checkout"), /declined/);
    step("declined payment releases tickets");

    mode.lose = true;
    await other.post("/api/tickets/reserve", order({ quantity: 1 }));
    assert.equal((await other.post("/api/tickets/pay", { source: "cnon:card-nonce-ok" })).status, "processing");
    mode.lose = false;
    const lost = [...payments.values()].at(-1);
    const event = { type: "payment.created", data: { object: { payment: lost } } };
    assert.equal((await hook(event, "wrong")).status, 401);
    assert.equal((await hook(event)).status, 200);
    assert.equal((await hook({ ...event, type: "payment.updated" })).status, 200);
    assert.equal((await (await other.get("/api/tickets/hold")).json()).status, "paid");
    assert.equal(mail.length, 2);
    step("signed webhook settles an uncertain payment once");

    const third = client();
    mode.lose = mode.hide = true;
    await third.post("/api/tickets/reserve", order({ quantity: 1 }));
    await third.post("/api/tickets/pay", { source: "cnon:card-nonce-ok" });
    mode.lose = false;
    await db.sql("update ticketing_orders set processing_at = now() - interval '1 minute' where status = 'processing'");
    assert.equal((await fetch(`${base}/api/tickets/cron`)).status, 401);
    mode.mailDown = true;
    await fetch(`${base}/api/tickets/cron`, { headers: { authorization: "Bearer local-cron-secret-value" } });
    mode.mailDown = mode.hide = false;
    assert.equal(payments.size, 3);
    assert.equal((await (await third.get("/api/tickets/hold")).json()).status, "paid");
    await db.sql("update ticketing_emails set claimed_at = now() - interval '1 hour' where status = 'failed'");
    await fetch(`${base}/api/tickets/cron`, { headers: { authorization: "Bearer local-cron-secret-value" } });
    assert.equal(mail.length, 3);
    step("reconciliation replays safely and failed email is retried");
  }

  const staff = client();
  assert.equal((await staff.post("/api/staff-checkin", { code: "x" })).http, 401);
  assert.equal((await staff.get("/staff/tickets/guests.csv")).status, 302);
  assert.equal((await staff.get("/staff/audience/contacts.csv")).status, 401);
  await staff.form("/api/staff-login", { intent: "choose", email: "owner@example.com", password: "local-test-pass", confirm: "local-test-pass" });
  const anonymousSeo = await client().get("/staff/seo/keywords?event=reverie-and-ember");
  assert.equal(anonymousSeo.status, 303);
  assert.equal(anonymousSeo.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(new URL(anonymousSeo.headers.get("location"), base).searchParams.get("next"), "/staff/seo/keywords?event=reverie-and-ember");
  const seo = await staff.get("/staff/seo?event=reverie-and-ember");
  assert.equal(seo.status, 200);
  assert.equal(seo.headers.get("cache-control"), "private, no-store");
  assert.match(await seo.text(), /Search Intelligence Overview/);
  assert.match(await staff.html("/staff/seo/content?event=future-event"), /does not have approved public search pages/);
  assert.equal((await staff.get("/staff/seo/audits", {
    method: "POST", headers: { origin: "https://not-the-staff-origin.example" }, body: new URLSearchParams({ action: "audit" }),
  })).status, 403);
  const eventHtml = await staff.html("/reverie-and-ember");
  assert.equal((eventHtml.match(/"@type":"Event"/g) ?? []).length, 1);
  assert.doesNotMatch(eventHtml, /"@type":"Offer"/);
  assert.equal((await staff.get("/the-evening")).status, 301);
  step("SEO auth, scope, public markup and redirect");

  const desk = await staff.html("/staff/tickets");
  assert.ok(desk.includes("$80") && desk.includes("Ada Guest"));
  const act = (data) => staff.form("/api/staff-ticketing", data);
  const paid = await db.rpc("get_order", { p_env: "sandbox", p_token: token });
  assert.equal((await staff.post("/api/staff-checkin", { code: paid.passes[0].code })).result, "checked_in");
  assert.equal((await staff.post("/api/staff-checkin", { code: paid.passes[0].code })).result, "duplicate");
  assert.match(await staff.html("/staff/tickets/check-in"), /Ada Guest/);
  assert.match(await staff.html("/staff/tickets/guests.csv"), /checked_in/);
  assert.match(await staff.html("/staff/tickets/inventory?event=all"), /\$12,725/);
  assert.match(await staff.html("/staff/tickets/orders?event=reverie-and-ember"), /Ada Guest/);
  assert.match(await staff.html("/staff/tickets/attendees?event=reverie-and-ember"), /Ada Guest/);
  for (const suffix of ["", "/orders", "/attendees", "/inventory", "/refunds", "/check-in"]) {
    const future = await staff.get(`/staff/tickets${suffix}?event=future-event`);
    assert.equal(future.status, 200);
    assert.doesNotMatch(await future.text(), /Ada Guest|\$12,725/);
  }
  assert.equal((await staff.get("/staff/tickets/guests.csv?event=future-event")).status, 404);
  assert.equal((await staff.post("/api/staff-checkin?event=future-event", { code: paid.passes[1].code })).http, 404);
  const audience = await staff.html("/staff/audience?event=reverie-and-ember&q=Ada");
  assert.match(audience, /Ada Guest/);
  assert.match(audience, /Unresolved source record/);
  assert.doesNotMatch(await staff.html("/staff/audience?event=future-event&q=Ada"), /Ada Guest/);
  await db.sql("insert into public.ticketing_waitlist(environment,category,name,email,quantity) values ('sandbox','ga','=1+1','csv-test@example.com',1)");
  const exportCsv = await staff.get("/staff/audience/contacts.csv?event=reverie-and-ember&q=csv-test");
  assert.equal(exportCsv.status, 200);
  assert.equal(exportCsv.headers.get("cache-control"), "private, no-store");
  assert.match(await exportCsv.text(), /\"'=1\+1\"/);
  assert.equal((await db.sql("select row_count from public.hq_audience_export_audit"))[0].row_count, 1);
  assert.match(await staff.html("/staff/audience/waitlist?event=reverie-and-ember&source=ga"), /csv-test@example.com/);
  step("staff dashboard, check-in, and export");
  if (hqOnly) await shutdown(0);
  await reconcilePayments();
  assert.match(await staff.html("/staff/tickets"), /\$160/);

  assert.match(await act({ intent: "allocate", kind: "sponsor", category: "vip", quantity: "2", firstName: "Sam", lastName: "Sponsor", email: "sam@example.com" }), /done=allocate/);
  mode.refundStatus = "PENDING";
  assert.match(await act({ intent: "refund", id: paid.id, seats: "2", reason: "test" }), /done=refund/);
  const refund = [...refunds.values()][0];
  refund.status = "COMPLETED";
  assert.equal((await hook({ type: "refund.updated", data: { object: { refund } } })).status, 200);
  assert.equal((await staff.post("/api/staff-checkin", { code: paid.passes[1].code })).result, "void");
  assert.match(mail.at(-1).subject, /Refund/);
  assert.match(await buyer.html(`/tickets/order/${token}`), /refunded/);
  assert.match(await act({ intent: "reminders", message: "See you soon" }), /done=reminders/);
  assert.match(mail.at(-1).subject, /almost here/);
  step("refunds void tickets; sponsor and reminder emails send");

  for (let i = 0; i < 3; i++) await act({ intent: "fill", category: "vip" });
  assert.match(await buyer.html("/tickets"), /Sold out/);
  assert.ok((await buyer.post("/api/tickets/waitlist", { category: "vip", name: "Wren", email: "w@example.com", quantity: 2 })).ok);
  assert.match(mail.at(-1).subject, /waitlist/);
  step("sold-out waitlist");

  for (const path of ["/staff", "/staff/analytics", "/staff/events/reverie-and-ember"]) assert.equal((await staff.get(path)).status, 200, path);
  step("existing staff pages load");
  await shutdown(0);
} catch (error) {
  console.error(error);
  await shutdown(1);
}
