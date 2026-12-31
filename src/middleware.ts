import { defineMiddleware } from "astro:middleware";

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://www.timelessconsortium.com https://timelessconsortium.com https://timeconsortium.vercel.app",
  "frame-ancestors 'none'",
].join("; ");

const localSquare = !process.env.VERCEL && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.TICKETING_LOCAL_SQUARE_URL ?? "")
  ? ` ${process.env.TICKETING_LOCAL_SQUARE_URL}`
  : "";
const squareCdn = `https://web.squarecdn.com https://sandbox.web.squarecdn.com${localSquare}`;
// Keep in step with the /tickets/checkout rule in vercel.json.
const checkoutPolicy = contentSecurityPolicy
  .replace("script-src 'self' 'unsafe-inline'", `script-src 'self' 'unsafe-inline' ${squareCdn}`)
  .replace("style-src 'self' 'unsafe-inline'", `style-src 'self' 'unsafe-inline' ${squareCdn}`)
  .replace("font-src 'self'", "font-src 'self' https://square-fonts-production-f.squarecdn.com https://d1g145x70srn7h.cloudfront.net")
  .replace("connect-src 'self'", `connect-src 'self' ${squareCdn} https://pci-connect.squareup.com https://pci-connect.squareupsandbox.com https://o160250.ingest.sentry.io`)
  + `; frame-src 'self' ${squareCdn}`;

export const onRequest = defineMiddleware(async (context, next) => {
  const response = await next();
  const path = context.url.pathname;
  response.headers.set("Content-Security-Policy", path === "/tickets/checkout" ? checkoutPolicy : contentSecurityPolicy);
  response.headers.set("X-Content-Type-Options", "nosniff");
  if (!response.headers.has("Referrer-Policy")) {
    response.headers.set("Referrer-Policy", path.startsWith("/tickets/order/") || /^\/staff(?:\/|$)/.test(path)
      ? "no-referrer" : "strict-origin-when-cross-origin");
  }
  if (process.env.VERCEL_ENV === "preview" || /^\/staff(?:\/|$)/.test(path)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  const camera = path === "/staff/tickets/check-in" || path === "/staff/tickets/check-in/scan" ? "camera=(self)" : "camera=()";
  response.headers.set("Permissions-Policy", `${camera}, microphone=(), geolocation=()`);
  return response;
});
