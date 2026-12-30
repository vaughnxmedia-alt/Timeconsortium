import type { APIRoute } from "astro";
import { analyticsHref, csv } from "../../../lib/analytics/model.mjs";
import { loadAnalyticsReport, operationLabels, resolveAnalyticsContext } from "../../../lib/analytics/service";
import { isStaff } from "../../../lib/backend/staff";

export const prerender = false;
const headers = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };
const text = (body: string, status: number) => new Response(body, {
  status, headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
});

export const GET: APIRoute = async ({ url, cookies }) => {
  const member = await isStaff(cookies);
  if (!member) return text("Staff sign-in required.", 401);
  if (!member.passwordSet) return text("Complete staff password setup before exporting.", 403);
  const context = await resolveAnalyticsContext(url);
  if ("error" in context) return text(context.error, 400);
  const { visitors, operations, lane } = await loadAnalyticsReport(context, { operations: true });
  if (visitors.state !== "ready") return text(visitors.message, visitors.state === "unsupported" ? 422 : 503);

  const output: (string | number)[][] = [
    ["Environment", "Event filter", "Time zone", "Period", "From", "Through", "Group", "Label", "Visits", "Views", "Active seconds", "Value"],
  ];
  for (const [period, from, to] of [
    ["current", context.from, context.to], ["previous", context.previousFrom, context.previousTo],
  ] as const) {
    const data = visitors.data[period];
    const prefix = [lane ?? "", context.event, "America/Chicago", period, from, to];
    output.push([...prefix, "total", "Measured traffic", data.sessions, data.views, data.active_seconds, ""]);
    output.push([...prefix, "total", "Unique consented browsers", "", "", "", data.unique_visitors]);
    output.push([...prefix, "total", "Returning consented browsers", "", "", "", data.returning_visitors]);
    output.push([...prefix, "conversion", "Measured visits that reached /tickets", data.ticket_sessions, "", "", ""]);
    for (const row of data.rows) {
      output.push([...prefix, row.dimension, row.label, row.sessions, row.views, row.active_seconds, ""]);
    }
    if (operations.state === "ready") {
      for (const key of Object.keys(operationLabels) as (keyof typeof operationLabels)[]) {
        output.push([...prefix, "operations: Reverie & Ember", `${operationLabels[key]}${key.endsWith("_cents") ? " (USD cents)" : ""}`, "", "", "", operations.data[period][key]]);
      }
      for (const { month, signups } of operations.data[period].launch_by_month) {
        output.push([...prefix, "launch signups by month", month, "", "", "", signups]);
      }
    } else {
      output.push([...prefix, "operations status", operations.message, "", "", "", ""]);
    }
  }
  return new Response(`\ufeff${csv(output)}`, {
    headers: {
      ...headers,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="visitor-intelligence-${context.event}-${context.from}-to-${context.to}.csv"`,
      link: `<${analyticsHref("/staff/analytics/reports", context)}>; rel="alternate"; type="text/html"`,
    },
  });
};
