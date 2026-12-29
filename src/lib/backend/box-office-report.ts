import type { SupabaseClient } from "@supabase/supabase-js";
import { orderTotal } from "./box-office";

export type ReportOrder = {
  id: string;
  kind: "paid" | "complimentary" | "sponsor";
  state: string;
  confirmation: string | null;
  first_name: string;
  last_name: string;
  email: string;
  quantity: number;
  unit_cents: number;
  tax_cents: number;
  customer_fee_cents: number;
  provider_fee_cents: number | null;
  paid_at: string | null;
  expires_at: string | null;
  referral: string | null;
  campaign: Record<string, string>;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  category: { label: string };
  tickets: { id: string; attendee: string; checked_in_at: string | null }[];
};

export async function boxOfficeOrders(db: SupabaseClient, event: string) {
  const orders: ReportOrder[] = [];
  const batch = 100;
  for (let offset = 0; ; offset += batch) {
    const result = await db.from("box_office_orders")
      .select("id,kind,state,confirmation,first_name,last_name,email,quantity,unit_cents,tax_cents,customer_fee_cents,provider_fee_cents,paid_at,expires_at,referral,campaign,city,region,postal_code,category:box_office_categories!inner(label,event_id),tickets:box_office_tickets(id,attendee,checked_in_at)")
      .eq("category.event_id", event).order("created_at", { ascending: false }).order("id")
      .range(offset, offset + batch - 1);
    if (result.error) throw new Error("Ticket reports are unavailable.");
    const rows = (result.data ?? []) as unknown as ReportOrder[];
    orders.push(...rows);
    if (rows.length < batch) return orders;
  }
}

export function reportTotals(orders: ReportOrder[]) {
  const paid = orders.filter(({ kind, state }) => kind === "paid" && (state === "paid" || state === "refunded"));
  const gross = paid.reduce((sum, order) => sum + order.unit_cents * order.quantity, 0);
  const taxes = paid.reduce((sum, order) => sum + order.tax_cents, 0);
  const buyerFees = paid.reduce((sum, order) => sum + order.customer_fee_cents, 0);
  const fees = paid.every(({ provider_fee_cents }) => provider_fee_cents !== null)
    ? paid.reduce((sum, order) => sum + (order.provider_fee_cents ?? 0), 0) : null;
  const refunded = paid.filter(({ state }) => state === "refunded");
  const refunds = refunded.reduce((sum, order) => sum + orderTotal(order), 0);
  const refundedTicketRevenue = refunded.reduce((sum, order) => sum + order.unit_cents * order.quantity + order.customer_fee_cents, 0);
  return {
    gross, taxes, buyerFees, fees, refunds,
    net: fees === null ? null : gross + buyerFees - refundedTicketRevenue - fees,
    paid: paid.filter(({ state }) => state === "paid").reduce((sum, order) => sum + order.quantity, 0),
    complimentary: orders.filter(({ kind, state }) => kind === "complimentary" && state === "paid").reduce((sum, order) => sum + order.quantity, 0),
    sponsor: orders.filter(({ kind, state }) => kind === "sponsor" && state === "paid").reduce((sum, order) => sum + order.quantity, 0),
    checkedIn: orders.filter(({ state }) => state === "paid").reduce((sum, order) => sum + order.tickets.filter((t) => t.checked_in_at).length, 0),
    abandoned: orders.filter(({ state, expires_at }) => state === "expired" || (state === "held" && Boolean(expires_at && Date.parse(expires_at) <= Date.now()))).length,
  };
}

export function csv(rows: unknown[][]) {
  return rows.map((row) => row.map((field) => {
    const value = String(field ?? "");
    const safe = typeof field === "string" && /^[\s\u0000-\u001f]*[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n");
}
