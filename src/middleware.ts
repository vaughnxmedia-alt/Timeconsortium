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

const sandboxSquare = "https://sandbox.web.squarecdn.com";
const checkoutPolicy = contentSecurityPolicy
  .replace("script-src 'self' 'unsafe-inline'", `script-src 'self' 'unsafe-inline' ${sandboxSquare}`)
  .replace("style-src 'self' 'unsafe-inline'", `style-src 'self' 'unsafe-inline' ${sandboxSquare}`)
  .replace("connect-src 'self'", `connect-src 'self' ${sandboxSquare} https://pci-connect.squareupsandbox.com`)
  .replace("font-src 'self'", "font-src 'self' https://square-fonts-production-f.squarecdn.com https://d1g145x70srn7h.cloudfront.net")
  + `; frame-src ${sandboxSquare}`;

export const onRequest = defineMiddleware(async (context, next) => {
  const response = await next();
  response.headers.set("Content-Security-Policy", context.url.pathname === "/tickets/checkout" ? checkoutPolicy : contentSecurityPolicy);
  response.headers.set("X-Content-Type-Options", "nosniff");
  if (!response.headers.has("Referrer-Policy")) response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  const camera = context.url.pathname === "/staff/tickets/check-in" ? "camera=(self)" : "camera=()";
  response.headers.set("Permissions-Policy", `${camera}, microphone=(), geolocation=()`);
  return response;
});
