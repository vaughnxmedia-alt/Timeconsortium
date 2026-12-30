import { createHmac, timingSafeEqual } from "node:crypto";
import { Resend } from "resend";

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const addressShape = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const eventKinds = new Set(["sent", "delivered", "bounced", "complained", "failed", "suppressed", "opened", "clicked"]);

export function emailAddress(value) {
  const address = typeof value === "string" ? value.trim().toLowerCase() : "";
  return address.length <= 254 && addressShape.test(address) ? address : "";
}

export function recipientMap(addresses, environment, secret) {
  if (!Array.isArray(addresses) || !secret) throw new Error("Audience unavailable.");
  const result = new Map();
  for (const candidate of addresses) {
    const address = emailAddress(candidate);
    if (!address) continue;
    const key = createHmac("sha256", secret).update(`marketing-email:${environment}:${address}`).digest("hex");
    result.set(key, address);
  }
  return result;
}

export function bearerMatches(header, secret) {
  if (typeof header !== "string" || secret.length < 16) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function utcSchedule(value, now = Date.now()) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const time = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(time) || time <= now || new Date(time).toISOString().slice(0, 16) !== value) return null;
  return new Date(time).toISOString();
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function messageContent(body, options) {
  const { eventName, unsubscribe, senderAddress } = options;
  const paragraphs = body.split(/\n{2,}/).map((text) => `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`).join("");
  const htmlFooter = unsubscribe
    ? `<p>You received this promotional email because you opted in. <a href="${escapeHtml(unsubscribe)}">Unsubscribe from marketing email</a>.</p>`
    : "<p>Staff test only. No campaign recipients were contacted.</p>";
  const textFooter = unsubscribe
    ? `You received this promotional email because you opted in.\nUnsubscribe from marketing email: ${unsubscribe}`
    : "Staff test only. No campaign recipients were contacted.";
  return {
    html: `<p>Timeless Consortium · ${escapeHtml(eventName)}</p>${paragraphs}${htmlFooter}` +
      (senderAddress ? `<p>${escapeHtml(senderAddress)}</p>` : ""),
    text: [`Timeless Consortium · ${eventName}`, body, textFooter, senderAddress].filter(Boolean).join("\n\n"),
    headers: unsubscribe ? { "List-Unsubscribe": `<${unsubscribe}>` } : undefined,
  };
}

// Verify the original raw payload using Resend's supported Svix verifier. Only
// return the allowlisted metadata; do not retain provider data.to or raw bodies.
export function verifiedDeliveryEvent(payload, headers, secret) {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signature = headers.get("svix-signature");
  if (!id || id.length > 200 || !timestamp || !signature) throw new Error("Invalid webhook.");
  const event = new Resend("webhook-verification-only").webhooks.verify({
    payload, headers: { id, timestamp, signature }, webhookSecret: secret,
  });
  const kind = typeof event?.type === "string" && event.type.startsWith("email.") ? event.type.slice(6) : "";
  const delivery = event?.data?.tags?.hq_marketing_delivery;
  const provider = event?.data?.email_id;
  const at = Date.parse(event?.created_at);
  if (!eventKinds.has(kind) || !uuid.test(delivery ?? "") || !uuid.test(provider ?? "") || !Number.isFinite(at)) return null;
  return { id, kind, delivery, provider, at: new Date(at).toISOString(), hard: kind === "bounced" && event.data.bounce?.type?.toLowerCase() === "permanent" };
}
