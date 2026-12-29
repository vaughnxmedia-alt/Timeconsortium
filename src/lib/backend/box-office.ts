import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";

export const featuredTicketEvent = "reverie-and-ember";

export const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const formatTicketMoney = (cents: number) => dollars.format(cents / 100);
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Offer = {
  category_id: string;
  category_slug: string;
  category_label: string;
  benefits: string[];
  release_id: string | null;
  release_label: string | null;
  unit_cents: number | null;
  available: number;
  status: "closed" | "scheduled" | "available" | "reserved" | "sold_out";
};

export function boxOfficeDatabase() {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function boxOfficeEvent(slug: string) {
  const db = boxOfficeDatabase();
  if (!db) return null;
  const result = await db.from("box_office_events").select(
    "id,slug,title,subtitle,venue,starts_at,hero_image_path,checkout_terms,refund_policy,accessibility_info,max_per_order,sales_enabled,capacity,sales_start_at,approval_at",
  ).eq("slug", slug).maybeSingle();
  if (result.error || !result.data) return null;
  return { db, event: result.data };
}

export function formText(form: FormData, key: string, max: number) {
  const value = form.get(key);
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : "";
}

export function sandboxTicketCheckout() {
  return env("TICKETING_SANDBOX_ENABLED") === "true" &&
    env("SQUARE_ENVIRONMENT") === "sandbox" &&
    Boolean(env("SQUARE_APPLICATION_ID") && env("SQUARE_LOCATION_ID") && env("SQUARE_ACCESS_TOKEN") &&
      env("SQUARE_WEBHOOK_SIGNATURE_KEY") && env("SQUARE_WEBHOOK_NOTIFICATION_URL") && env("SQUARE_MERCHANT_ID"));
}

export const reservationCookie = "tc_ticket_reservation";

export type GuestReservation = {
  id: string; state: string; first_name: string; last_name: string; email: string; phone: string;
  quantity: number; unit_cents: number; tax_cents: number; customer_fee_cents: number;
  currency: string; expires_at: string; confirmation: string | null;
  category: { label: string; event: { title: string; venue: string; starts_at: string; arrival_instructions: string | null } };
};

export async function reservationByToken(token: string) {
  const db = boxOfficeDatabase();
  if (!db || !uuid.test(token)) return null;
  const { data, error } = await db.from("box_office_orders").select(
    "id,state,first_name,last_name,email,phone,quantity,unit_cents,tax_cents,customer_fee_cents,currency,expires_at,confirmation,category:box_office_categories!inner(label,event:box_office_events!inner(title,venue,starts_at,arrival_instructions))",
  ).eq("access_token", token).maybeSingle();
  if (error || !data) return null;
  return data as unknown as GuestReservation;
}

export function orderTotal(order: { unit_cents: number; quantity: number; tax_cents: number; customer_fee_cents: number }) {
  return order.unit_cents * order.quantity + order.tax_cents + order.customer_fee_cents;
}


export async function allowBoxOfficeRequest(db: SupabaseClient, scope: "waitlist" | "reserve", address: string) {
  const secret = env("SIGNING_SECRET") || env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret) return false;
  const fingerprint = createHmac("sha256", secret).update(`ticketing-rate:${address || "local"}`).digest("hex");
  const { data, error } = await db.rpc("box_office_rate_limit", { p_scope: scope, p_fingerprint: fingerprint });
  return !error && data === true;
}
