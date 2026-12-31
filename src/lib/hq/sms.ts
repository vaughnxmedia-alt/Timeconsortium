import { env } from "../backend/env";

export function smsConfigured() {
  return Boolean(env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN") && env("TWILIO_FROM_NUMBER"));
}

export async function sendSms(to: string, body: string) {
  if (!smsConfigured()) return { ok: false as const, reason: "unconfigured" };
  const sid = env("TWILIO_ACCOUNT_SID");
  const auth = Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64");
  const payload = new URLSearchParams({ To: to, From: env("TWILIO_FROM_NUMBER"), Body: body });
  try {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: payload,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false as const, reason: "rejected" };
    return { ok: true as const };
  } catch {
    return { ok: false as const, reason: "unavailable" };
  }
}
