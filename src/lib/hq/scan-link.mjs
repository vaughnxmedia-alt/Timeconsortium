export const SCAN_TTL_SECONDS = 4 * 60 * 60;
export const scanTokenPattern = /^[0-9a-f]{64}$/;

export function phoneDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function phoneE164(value) {
  const raw = String(value ?? "").trim();
  const digits = phoneDigits(raw);
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (raw.startsWith("+") && digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return "";
}

export function phoneLast4(value) {
  const digits = phoneDigits(value);
  return digits.slice(-4);
}

export function handheldDevice(ua = "", touchPoints = 0, coarse = false) {
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return true;
  if (/iPad/i.test(ua)) return true;
  return coarse && touchPoints > 1 && !/Windows NT|Macintosh|Linux x86_64/i.test(ua);
}

export function scanLink(origin, token) {
  return `${origin.replace(/\/$/, "")}/staff/tickets/check-in/scan?token=${token}`;
}

export function smsCompose(phone, link) {
  const body = `Timeless Consortium check-in: open this link, allow the camera, and scan the guest QR code. ${link}`;
  return `sms:${phone}?&body=${encodeURIComponent(body)}`;
}
