export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../../lib/backend/staff";
import { boxOfficeEvent, featuredTicketEvent, orderTotal } from "../../../lib/backend/box-office";
import { boxOfficeOrders, csv } from "../../../lib/backend/box-office-report";

export const GET: APIRoute = async ({ cookies, url }) => {
  const member = await isStaff(cookies);
  if (!member?.passwordSet || member.role !== "owner") return new Response(null, { status: 403 });
  const office = await boxOfficeEvent(url.searchParams.get("event") || featuredTicketEvent);
  if (!office) return new Response(null, { status: 404 });
  const orders = await boxOfficeOrders(office.db, office.event.id);
  const financial = url.searchParams.get("type") === "financial";
  const rows = financial ? [
    ["Confirmation", "Allocation", "Status", "Admission", "Quantity", "Unit price (cents)", "Taxes (cents)", "Customer fees (cents)", "Provider fees (cents)", "Order total (cents)", "Refund (cents)", "Issued", "Referral", "Campaign"],
    ...orders.filter((order) => order.paid_at).map((order) => [
      order.confirmation, order.kind, order.state, order.category.label, order.quantity, order.unit_cents, order.tax_cents,
      order.customer_fee_cents, order.provider_fee_cents, orderTotal(order), order.state === "refunded" ? orderTotal(order) : 0,
      order.paid_at, order.referral, order.campaign.utm_campaign,
    ]),
  ] : [
    ["Confirmation", "Attendee", "Purchaser email", "Admission", "Allocation", "Checked in", "City", "State", "ZIP"],
    ...orders.filter((order) => order.state === "paid").flatMap((order) => order.tickets.map((ticket) => [
      order.confirmation, ticket.attendee, order.email, order.category.label, order.kind, ticket.checked_in_at, order.city, order.region, order.postal_code,
    ])),
  ];
  return new Response(csv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${financial ? "ticket-financial-report" : "ticket-guest-list"}.csv"`,
    },
  });
};
