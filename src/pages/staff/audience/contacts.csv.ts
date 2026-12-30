export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../../lib/backend/staff";
import {
  audienceExportLimit, audienceFilters, audienceIdentities, audienceSources, auditAudienceExport, listAudience,
} from "../../../lib/hq/audience";
import { hqEvent, privateHeaders } from "../../../lib/hq/ticket-operations";
import { csv } from "../../../lib/ticketing/catalog.mjs";
import { lane } from "../../../lib/ticketing/db";

export const GET: APIRoute = async ({ cookies, url }) => {
  const headers = new Headers();
  privateHeaders(headers);
  headers.set("X-Content-Type-Options", "nosniff");
  function fail(message: string, status: number) {
    return new Response(message, { status, headers });
  }
  const member = await isStaff(cookies);
  if (!member) return fail("Sign in to HQ before exporting.", 401);
  if (!member.passwordSet || member.role !== "owner") return fail("Only an owner can export the directory.", 403);
  const event = await hqEvent(url);
  if (!event) return fail("Event not found.", 404);
  try {
    const data = await listAudience(event, audienceFilters(url), { exporting: true });
    if (data.total > audienceExportLimit) return fail("Too many records. Narrow your filters before exporting.", 422);
    await auditAudienceExport(member.id, event, data.rows.length);
    const rows = [
      ["Environment", "Event filter", "Record ID", "Name", "Email", "Phone", "Identity", "Sources", "Promotional email eligibility", "Last activity (UTC)"],
      ...data.rows.map((record) => [
        lane(), event, record.id, record.name, record.email, record.phone, audienceIdentities[record.identity],
        [...new Set(record.memberships.map((item) => audienceSources[item.source] ?? item.source))].join("; "),
        record.email_eligible ? "Eligible" : "Not eligible", new Date(record.latest).toISOString(),
      ]),
    ];
    headers.set("Content-Type", "text/csv; charset=utf-8");
    headers.set("Content-Disposition", `attachment; filename="audience-${lane()}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return new Response(`\ufeff${csv(rows)}`, { headers });
  } catch {
    return fail("The audience export was unavailable.", 503);
  }
};
