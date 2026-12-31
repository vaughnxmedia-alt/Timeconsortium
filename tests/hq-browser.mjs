// Start `npm run test:e2e -- --serve` in a clean checkout before running this.
// Only loopback is supported. Never use a real staff credential or provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { departments } from "../src/lib/hq/navigation.mjs";

const origin = "http://127.0.0.1:4391";
const output = process.env.HQ_SCREENSHOTS ? resolve(process.env.HQ_SCREENSHOTS) : "";
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.env.HQ_BROWSER_CHANNEL || undefined });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const password = process.env.HQ_LOCAL_TEST_PASSWORD || `Local-only-${randomUUID()}`;
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

try {
  const protectedPage = await page.goto(`${origin}/staff/analytics/geography?event=reverie-and-ember`);
  assert.equal(protectedPage?.status(), 200);
  assert.match(page.url(), /next=/);
  await page.getByLabel("Email", { exact: true }).fill("owner@example.com");
  await page.getByLabel("Password", { exact: true }).fill(password);
  const choosing = await page.getByRole("button", { name: "Save password" }).isVisible();
  if (choosing) await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await Promise.all([
    page.waitForURL(/\/staff\/analytics\/geography\?event=reverie-and-ember$/),
    page.getByRole("button", { name: choosing ? "Save password" : "Sign in", exact: true }).click(),
  ]);
  const sidebar = page.getByRole("navigation", { name: "HQ departments" });
  assert.equal(await sidebar.locator("summary").count(), 5);
  const search = page.getByRole("searchbox", { name: "Search pages and events" });
  await search.fill("Customer Directory");
  await page.locator("#hq-search-results").getByRole("link", { name: "Customer Directory" }).click();
  assert.equal(new URL(page.url()).pathname, "/staff/audience");

  const routes = new Set(departments.flatMap((department) => department.pages.map((route) => route.href)));
  for (const route of routes) {
    const response = await page.request.get(`${origin}${route}`, { maxRedirects: 0 });
    assert.equal(response.status(), 200, route);
    assert.match(response.headers()["cache-control"] ?? "", /no-store/, route);
    assert.match(response.headers()["x-robots-tag"] ?? "", /noindex/, route);
  }
  for (const [index, department] of departments.entries()) {
    const route = department.pages[0].href;
    await page.goto(`${origin}${route}`);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    assert.equal(await sidebar.locator("details[open] summary").textContent().then((text) => text?.includes(department.label)), true);
    if (output) await page.screenshot({ path: `${output}/hq-${index + 1}.png`, fullPage: true, animations: "disabled" });
  }

  const name = `Local HQ Fixture ${randomUUID().slice(0, 6)}`;
  const create = await page.request.post(`${origin}/api/staff-events`, {
    maxRedirects: 0, headers: { origin }, form: { name, date: "2027-06-01", venue: "Test Venue" },
  });
  assert.ok([302, 303].includes(create.status()));
  await page.goto(`${origin}/staff`);
  await page.getByLabel("Event", { exact: true }).selectOption({ label: name });
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByText("Reverie & Ember figures are excluded.", { exact: false }).waitFor();

  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(`${origin}/staff/settings`);
  assert.equal(await sidebar.isVisible(), false);
  await page.locator("label.hq-menu").click();
  await sidebar.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile page must fit viewport");

  const visitor = await context.newPage();
  await visitor.goto(`${origin}/`);
  const choices = visitor.getByRole("complementary", { name: "Your cookie choices" });
  await choices.getByRole("button", { name: "Reject Nonessential" }).click();
  assert.equal(await choices.isVisible(), false);
  await visitor.getByRole("button", { name: "Cookie preferences" }).click();
  await choices.getByRole("button", { name: "Customize Preferences" }).click();
  await choices.getByLabel("Allow optional analytics").check();
  await choices.getByRole("button", { name: "Save Preferences" }).click();
  assert.equal((await context.cookies()).find(({ name }) => name === "tc_analytics_choice_v1")?.value, "deny");
  await choices.getByRole("button", { name: "Accept All" }).click();
  assert.equal((await context.cookies()).find(({ name }) => name === "tc_analytics_choice_v1")?.value, "allow");
  assert.deepEqual(errors, []);
  console.log(`HQ browser checks passed: ${routes.size} staff routes, deep-link login, search, event isolation, mobile navigation, and consent.`);
} finally {
  await browser.close();
}
