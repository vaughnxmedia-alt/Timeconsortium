export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../../lib/backend/staff";
import { hasReverieData, hqEvent, loadTicketReport, privateHeaders } from "../../../lib/hq/ticket-operations";
import { categoryLabel, csv, releaseLabel } from "../../../lib/ticketing/catalog.mjs";
import { lane } from "../../../lib/ticketing/db";

export const GET: APIRoute = async ({ cookies, redirect, url }) => {
  const headers = new Headers();
  privateHeaders(headers);
  headers.set("X-Content-Type-Options", "nosniff");
  const member = await isStaff(cookies);
  if (!member) return redirect("/staff?next=/staff/tickets");
  if (!member.passwordSet) return redirect("/staff/password");
  const event = url.searchParams.has("event") ? await hqEvent(url) : "all";
  if (!hasReverieData(event)) return new Response("No guest export is configured for this event.", { status: 404, headers });
  const report = await loadTicketReport(event);
  if (!report) return new Response("Guest export is unavailable.", { status: 503, headers });
  const rows: unknown[][] = [
    ["Environment", "Order", "Ticket", "First name", "Last name", "Email", "Phone", "Admission", "Type", "Release", "Organization", "Price", "Payment status", "Ticket status", "Checked in at", "Checked in by", "Confirmation email", "Purchased at", "Notes"],
  ];
  for (const order of report.orders) {
    if (!order.paid_at) continue;
    for (const pass of order.passes) {
      rows.push([
        order.environment, order.reference, `${pass.position} of ${order.quantity}`, order.first_name, order.last_name,
        order.email, order.phone, categoryLabel(order.category), order.kind, releaseLabel(order.release), order.organization,
        (order.unit_cents / 100).toFixed(2), order.status, pass.status, pass.checked_in_at ?? "", pass.checked_in_by,
        order.mail?.status ?? "",
        order.paid_at, order.notes,
      ]);
    }
  }
  headers.set("Content-Type", "text/csv; charset=utf-8");
  headers.set("Content-Disposition", `attachment; filename="reverie-ember-guests-${lane()}-${new Date().toISOString().slice(0, 10)}.csv"`);
  return new Response(`\ufeff${csv(rows)}`, { headers });
};
