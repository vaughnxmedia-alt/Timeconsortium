export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../../lib/backend/staff";
import { categoryLabel, csv, releaseLabel } from "../../../lib/ticketing/catalog.mjs";
import { lane, rpc, type Report } from "../../../lib/ticketing/db";

export const GET: APIRoute = async ({ cookies, redirect }) => {
  const member = await isStaff(cookies);
  if (!member) return redirect("/staff?next=/staff/tickets");
  if (!member.passwordSet) return redirect("/staff/password");
  const report = await rpc<Report>("report", { p_env: lane() });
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
  return new Response(`\ufeff${csv(rows)}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="reverie-ember-guests-${lane()}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "private, no-store",
    },
  });
};
