import { createHash, randomBytes } from "node:crypto";
import { lane, rpc, siteOrigin } from "../ticketing/db";
import { SCAN_TTL_SECONDS, phoneE164, phoneLast4, scanLink, scanTokenPattern, smsCompose } from "./scan-link.mjs";
import { sendSms, smsConfigured } from "./sms";

export function hashScanToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function openScanSession(phone: string, actor: string) {
  const e164 = phoneE164(phone);
  if (!e164) return { ok: false as const, message: "Enter a valid phone number." };
  const token = randomBytes(32).toString("hex");
  const id = await rpc<string | null>("scan_open", {
    p_env: lane(),
    p_token_hash: hashScanToken(token),
    p_phone_last4: phoneLast4(e164),
    p_actor: actor,
    p_ttl_seconds: SCAN_TTL_SECONDS,
  });
  if (!id) return { ok: false as const, message: "The scanner link could not be created." };
  const link = scanLink(siteOrigin(), token);
  const text = `Timeless Consortium check-in: open this link, allow the camera, and scan the guest QR code. ${link}`;
  const sent = await sendSms(e164, text);
  return {
    ok: true as const,
    id,
    link,
    phoneLast4: phoneLast4(e164),
    sent: sent.ok,
    smsConfigured: smsConfigured(),
    compose: smsCompose(e164, link),
    expiresIn: SCAN_TTL_SECONDS,
  };
}

export async function lookupScanSession(token: string) {
  if (!scanTokenPattern.test(token)) return null;
  try {
    return await rpc<{ id: string; actor: string; expires_at: string } | null>("scan_lookup", {
      p_env: lane(),
      p_token_hash: hashScanToken(token),
    });
  } catch {
    return null;
  }
}

export async function noteScanResult(token: string, result: Record<string, unknown>) {
  if (!scanTokenPattern.test(token)) return false;
  return rpc<boolean>("scan_note", { p_env: lane(), p_token_hash: hashScanToken(token), p_result: result });
}

export async function scanSessionStatus(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return rpc<Record<string, unknown> | null>("scan_status", { p_env: lane(), p_id: id });
}
