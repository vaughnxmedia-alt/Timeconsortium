// Local browser smoke test with disposable PostgreSQL and a loopback Data API.
// Provide the module path for an installed Playwright and a local Chrome browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CONSENT_COOKIE, SESSION_COOKIE, VISITOR_COOKIE } from "../src/lib/analytics/model.mjs";
import { startDatabase } from "./harness.mjs";

const remote = process.env.VISITOR_TEST_PLAYWRIGHT;
assert.ok(remote, "Set VISITOR_TEST_PLAYWRIGHT to the path to Playwright's index.mjs.");
const { chromium } = await import(remote);
const source = fileURLToPath(new URL("../", import.meta.url));
const project = await mkdtemp(join(tmpdir(), "tc-visitor-"));
let db, mock, astro, browser;
try {
  for (const entry of ["node_modules", "public"]) {
    await symlink(join(source, entry), join(project, entry));
  }
  // Astro's virtual module compiler uses physical source paths as cache keys.
  await Promise.all(["astro.config.mjs", "tsconfig.json", "package.json", "src"].map((entry) =>
    cp(join(source, entry), join(project, entry), { recursive: true, filter: (path) => !path.split("/").at(-1).startsWith("._") }),
  ));
  db = await startDatabase();
  const staff = randomUUID();
  const unconfigured = randomUUID();
  const hash = (raw) => createHash("sha256").update(raw).digest("hex");
  await db.sql("insert into public.staff_members (id,email,role,status,password_hash,created_at) values ('staff-ready','staff@example.test','member','active','set',now()), ('staff-new','new@example.test','member','active','',now())");
  await db.sql("insert into public.staff_sessions (id,member_id,token_hash,expires_at,created_at) values ('ready','staff-ready',$1,now() + interval '1 hour',now()), ('new','staff-new',$2,now() + interval '1 hour',now())", [hash(staff), hash(unconfigured)]);
  await db.sql("insert into public.ticket_list (id,created_at,email) values ('waitlist-test',now(),'waitlist@example.test')");
  await db.sql("insert into public.staff_events (id,slug,name,event_date,venue,created_at) values ('later-id','later-event','Later Event','2027-06-01','Test Venue',now())");

  const readTables = new Set(["staff_members", "staff_links", "staff_sessions", "staff_avatars", "staff_events", "vendors", "sponsors", "ticket_list", "access_tokens"]);
  const procedures = new Set(["tc_visitor_start", "tc_visitor_start_identified", "tc_visitor_active",
    "tc_visitor_report", "tc_visitor_identified_report", "tc_visitor_operations", "ticketing_state"]);
  mock = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://127.0.0.1");
      const name = pathname.split("/").at(-1);
      let output;
      if (pathname.startsWith("/rest/v1/rpc/") && procedures.has(name)) {
        let body = "";
        for await (const chunk of req) body += chunk;
        const args = Object.entries(JSON.parse(body));
        assert.ok(args.every(([key]) => /^[a-z_]+$/.test(key)));
        const parameters = args.map(([key], i) => `${key} => $${i + 1}`).join(", ");
        output = (await db.sql(`select public.${name}(${parameters}) as data`, args.map(([, value]) => value)))[0].data;
      } else if (pathname === `/rest/v1/${name}` && readTables.has(name)) {
        output = await db.sql(`select * from public.${name}`);
      } else {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(output));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ message: error.message }));
    }
  }).listen(0, "127.0.0.1");
  await once(mock, "listening");

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  astro = spawn(process.execPath, [join(source, "node_modules/astro/astro.js"), "dev", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: project,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ASTRO_TELEMETRY_DISABLED: "1",
      SUPABASE_URL: `http://127.0.0.1:${mock.address().port}`, SUPABASE_SECRET_KEY: "local-test",
      VISITOR_ANALYTICS_ENABLED: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  let ready = false;
  for (let i = 0; i < 600; i++) {
    if (astro.exitCode !== null) break;
    if (await fetch(`${base}/about`, { signal: AbortSignal.timeout(6000) }).then((response) => response.ok).catch(() => false)) { ready = true; break; }
    await delay(250);
  }
  assert.ok(ready, "Disposable Astro app failed to start.");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
  });
  // Keep the entire fixture offline except for loopback.
  await context.route("**/*", (route) => route.request().url().startsWith(`${base}/`) && route.request().resourceType() !== "font"
    ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("Browser script error:", error.message));
  const visits = [];
  page.on("request", (request) => {
    if (request.url() === `${base}/api/visitor-intelligence`) visits.push(request.postDataJSON());
  });
  await page.goto(`${base}/about?utm_campaign=preview_test&token=should_never_be_sent`, { waitUntil: "domcontentloaded", referer: "https://www.google.com/" });
  await page.getByRole("heading", { name: "Your cookie choices" }).waitFor();
  assert.equal(visits.length, 0);
  await page.locator("[data-visitor-deny]").click();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Cookie preferences" }).waitFor();
  assert.equal(visits.length, 0);
  assert.equal((await context.cookies()).find(({ name }) => name === CONSENT_COOKIE).value, "deny");
  assert.ok(!(await context.cookies()).some(({ name }) => name === SESSION_COOKIE || name === VISITOR_COOKIE));
  await page.getByRole("button", { name: "Cookie preferences" }).click();
  await page.getByRole("button", { name: "Customize Preferences" }).click();
  await page.getByRole("checkbox", { name: "Allow optional analytics" }).check();
  await page.getByRole("button", { name: "Save Preferences" }).click();
  assert.equal(visits.length, 0);
  assert.equal((await context.cookies()).find(({ name }) => name === CONSENT_COOKIE).value, "deny");
  const initial = page.waitForResponse((response) => response.url().endsWith("/api/visitor-intelligence") && response.status() === 200);
  await page.getByRole("button", { name: "Accept All" }).click();
  await initial;
  await page.waitForFunction((name) => document.cookie.includes(`${name}=`), SESSION_COOKIE);
  assert.equal(visits[0].campaign, "preview_test");
  assert.ok(!JSON.stringify(visits[0]).includes("should_never_be_sent"));
  const firstSession = (await context.cookies()).find(({ name }) => name === SESSION_COOKIE).value;
  const firstBrowser = (await context.cookies()).find(({ name }) => name === VISITOR_COOKIE).value;
  const next = page.waitForResponse((response) => response.url().endsWith("/api/visitor-intelligence") && response.status() === 200);
  await page.goto(`${base}/reverie-and-ember`);
  await next;
  assert.equal((await context.cookies()).find(({ name }) => name === SESSION_COOKIE).value, firstSession);
  await page.waitForResponse((response) => response.url().endsWith("/api/visitor-intelligence") && response.status() === 204, { timeout: 22_000 });
  await page.getByRole("button", { name: "Cookie preferences" }).click();
  await page.locator("[data-visitor-deny]").click();
  assert.ok(!(await context.cookies()).some(({ name }) => name === SESSION_COOKIE || name === VISITOR_COOKIE));
  const previous = visits.length;
  await page.goto(`${base}/about`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Cookie preferences" }).waitFor();
  assert.equal(visits.length, previous);

  const ingest = (headers = {}, path = "/about") => fetch(`${base}/api/visitor-intelligence`, {
    method: "POST", headers: { origin: base, "content-type": "application/json", ...headers },
    body: JSON.stringify({ kind: "view", id: randomUUID(), path }),
  });
  assert.equal((await ingest()).status, 403);
  assert.equal((await ingest({ cookie: `${CONSENT_COOKIE}=allow`, "sec-gpc": "1" })).status, 403);
  assert.equal((await ingest({ cookie: `${CONSENT_COOKIE}=allow` }, "/tickets/order/private-token")).status, 400);
  assert.equal((await ingest({ origin: "https://example.test", cookie: `${CONSENT_COOKIE}=allow` })).status, 403);

  const privateReport = "/staff/analytics/report.csv?event=reverie-and-ember";
  assert.equal((await fetch(base + privateReport)).status, 401);
  assert.equal((await fetch(base + privateReport, { headers: { cookie: `staff_session=${unconfigured}` } })).status, 403);
  const response = await fetch(base + privateReport, { headers: { cookie: `staff_session=${staff}` } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private.*no-store/);
  const content = await response.text();
  assert.match(content, /"current".*"Measured traffic","1","1"/);
  assert.match(content, /"Launch notification signups","","","","1"/);
  assert.ok(!content.includes(firstSession) && !content.includes(firstBrowser) && !content.includes("waitlist@example.test"));
  for (const route of ["", "/visitors", "/pages", "/geography", "/acquisition", "/conversions", "/reports"]) {
    const report = await fetch(`${base}/staff/analytics${route}?event=reverie-and-ember`, { headers: { cookie: `staff_session=${staff}` } });
    assert.equal(report.status, 200, route);
    const html = await report.text();
    assert.match(html, /Website traffic/);
    assert.ok(!html.includes("data-visitor-consent"));
  }
  const future = await fetch(`${base}/staff/analytics?event=later-event`, { headers: { cookie: `staff_session=${staff}` } });
  assert.match(await future.text(), /no instrumented public page/);
  console.log("Visitor workflow passed: consent, denial, rotation cookie reuse, heartbeat, withdrawal, request guards, isolated event scopes, and private CSV.");
} finally {
  await browser?.close();
  if (astro && astro.exitCode === null) {
    astro.kill();
    await once(astro, "exit");
  }
  if (mock) await new Promise((resolve) => mock.close(resolve));
  await db?.stop();
  await rm(project, { recursive: true, force: true });
}
