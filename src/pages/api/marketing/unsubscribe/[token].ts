import type { APIRoute } from "astro";
import { uuid } from "../../../../lib/marketing/core.mjs";
import { marketingRpc } from "../../../../lib/marketing/service";
import { lane } from "../../../../lib/ticketing/db";

export const prerender = false;
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Content-Type": "text/html; charset=utf-8",
};

function page(message: string, status = 200, confirmation = false) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Email preferences | Timeless Consortium</title><body><main><h1>Email preferences</h1><p>${message}</p>${confirmation
    ? '<form method="post"><button type="submit">Unsubscribe from marketing email</button></form>'
    : ""}</main></body></html>`, { status, headers });
}

// GET never changes suppression state; mailbox link scanners can safely visit.
export const GET: APIRoute = ({ params }) => uuid.test(params.token ?? "")
  ? page("Confirm below to stop promotional email from Timeless Consortium. This does not affect tickets, receipts or account mail.", 200, true)
  : page("This link is not valid.", 404);

export const POST: APIRoute = async ({ params, request, url }) => {
  if (request.headers.get("origin") !== url.origin) return page("Open the unsubscribe link and try again.", 403);
  if (!uuid.test(params.token ?? "")) return page("This link is not valid.", 404);
  try {
    const saved = await marketingRpc<boolean>("unsubscribe", { p_env: lane(), p_token: params.token });
    return saved ? page("You’re unsubscribed from Timeless Consortium marketing email.")
      : page("This link is not valid.", 404);
  } catch {
    return page("We couldn’t save your preference. Please try again.", 503);
  }
};
