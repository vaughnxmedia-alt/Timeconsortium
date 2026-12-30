import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "../backend/env";
import { laneFor } from "./catalog.mjs";

export type Lane = "sandbox" | "production";
export type Category = "ga" | "vip";
export type ReleaseId = "early" | "regular" | "final";

export type Settings = {
  environment: Lane;
  launch_at: string;
  sales_close_at: string;
  max_per_order: number;
  venue_capacity: number | null;
  venue_name: string;
  paid_ga_inventory: number;
  paid_vip_inventory: number;
  reserved_allocation: number;
  capacity_confirmed: boolean;
  policies_confirmed: boolean;
  tax_confirmed: boolean;
  tax_rate_bps: number;
  tax_inclusive: boolean;
  checkout_terms: string;
  refund_policy: string;
  tax_treatment: string;
  arrival_instructions: string;
  email_verified_at: string | null;
  approved_at: string | null;
  approved_by: string;
  approved_policy_version: number | null;
  policy_version: number;
  funnel_preview: boolean;
  paused: boolean;
};

export type Offer = {
  category: Category;
  release: ReleaseId | null;
  price_cents: number | null;
  available: number;
  status: "available" | "reserved" | "sold_out";
};

export type State = {
  settings: Settings;
  offers: Offer[];
  catalog: { category: string; release: string; price_cents: number; inventory: number }[];
  server_now: string;
};

export type Pass = {
  id: string;
  position: number;
  code: string;
  status: "valid" | "checked_in" | "void";
  checked_in_at: string | null;
  checked_in_by: string;
};

export type Refund = {
  id: string;
  amount_cents: number;
  quantity: number;
  status: string;
  reason: string;
  created_by: string;
  created_at: string;
};

export type Order = {
  id: string;
  environment: Lane;
  reference: string;
  access_token: string;
  kind: "paid" | "complimentary" | "sponsor";
  status: "held" | "processing" | "paid" | "failed" | "expired" | "cancelled" | "refunded";
  category: Category;
  release: ReleaseId | null;
  quantity: number;
  unit_cents: number;
  total_cents: number;
  currency: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  organization: string;
  notes: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  processing_at: string | null;
  payment_source?: string | null;
  square_payment_id: string | null;
  receipt_url: string;
  paid_at: string | null;
  failure: string;
  refunded_cents: number;
  tax_cents: number;
  processing_fee_cents: number;
  refunded_quantity: number;
  refund_pending: boolean;
  needs_review: string;
  server_now: string;
  passes: Pass[];
  refunds: Refund[];
  mail: { status: string; sent_at: string | null; error: string; attempts: number } | null;
};

export type WaitlistEntry = {
  id: string;
  category: Category;
  name: string;
  email: string;
  quantity: number;
  created_at: string;
};

export type Report = {
  settings: Settings;
  offers: Offer[];
  occupancy: { paid: number; complimentary: number; sponsor: number; held: number; legacy: number };
  releases: {
    category: Category;
    release: ReleaseId;
    price_cents: number;
    inventory: number;
    sold: number;
    held: number;
    available: number;
    closed: boolean;
    revenue_cents: number;
  }[];
  orders: Order[];
  abandoned: number;
  waitlist: WaitlistEntry[];
  reminders: { sent: number; waiting: number; failed: number };
};

export type Result = { ok: boolean; code?: string; order?: Order; duplicate?: boolean; available?: number; max?: number; id?: string | null };

export function lane(): Lane {
  return laneFor(env("VERCEL_ENV")) as Lane;
}

/** Local-only overrides for automated tests. Ignored on Vercel and for any non-loopback host. */
export function localOverride(name: string) {
  if (env("VERCEL") || env("VERCEL_ENV")) return "";
  const value = env(name);
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(value) ? value : "";
}

export function readConfig(name: string) {
  const local = localOverride("TICKETING_LOCAL_DB_URL");
  if (local && name === "SUPABASE_URL") return local;
  if (local && name === "SUPABASE_SECRET_KEY") return "local-test";
  return env(name);
}

let cached: { key: string; client: SupabaseClient } | null = null;

function client() {
  const url = readConfig("SUPABASE_URL");
  const key = readConfig("SUPABASE_SECRET_KEY") || readConfig("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  if (cached?.key !== url + key) {
    cached = {
      key: url + key,
      client: createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }),
    };
  }
  return cached.client;
}

export function databaseConfigured() {
  return client() !== null;
}

export async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const db = client();
  if (!db) throw new Error("Ticketing database is not configured.");
  const { data, error } = await db.rpc(`ticketing_${name}`, args);
  if (error) throw new Error(`ticketing_${name}: ${error.message}`);
  return data as T;
}

export const tokenPattern = /^[0-9a-f]{64}$/;
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadState(): Promise<State | null> {
  if (!databaseConfigured()) return null;
  try {
    return await rpc<State | null>("state", { p_env: lane() });
  } catch (error) {
    console.error("Ticketing state unavailable", error instanceof Error ? error.message : "");
    return null;
  }
}

export async function orderByToken(token: string, includePrivate = false) {
  if (!tokenPattern.test(token) || !databaseConfigured()) return null;
  return rpc<Order | null>("get_order", { p_env: lane(), p_token: token, p_private: includePrivate });
}

export async function orderById(id: string, includePrivate = false) {
  if (!uuidPattern.test(id)) return null;
  return rpc<Order | null>("get_order", { p_env: lane(), p_id: id, p_private: includePrivate });
}

export async function allow(scope: string, address: string, max: number) {
  const secret = readConfig("SUPABASE_SECRET_KEY") || readConfig("SUPABASE_SERVICE_ROLE_KEY");
  const bucket = `${scope}:${createHmac("sha256", secret).update(address || "local").digest("hex").slice(0, 32)}`;
  return rpc<boolean>("allow", { p_env: lane(), p_bucket: bucket, p_max: lane() === "sandbox" ? max * 5 : max });
}

export function siteOrigin() {
  if (lane() === "production") return "https://www.timelessconsortium.com";
  const configured = env("TICKETS_SITE_URL");
  if (/^https:\/\/[a-z0-9.-]+$/i.test(configured)) return configured;
  const host = env("VERCEL_BRANCH_URL") || env("VERCEL_URL");
  if (host) return `https://${host}`;
  return localOverride("TICKETS_SITE_URL") || "http://127.0.0.1:4321";
}

export function guestName(order: Pick<Order, "first_name" | "last_name">) {
  return [order.first_name, order.last_name].filter(Boolean).join(" ");
}
