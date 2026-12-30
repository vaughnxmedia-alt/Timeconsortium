import type { APIContext } from "astro";
import { caller } from "../backend/limit";

export const HOLD_COOKIE = "tc_ticket_hold";

export function json(body: unknown, status = 200, cache = "no-store") {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": cache },
  });
}

export function address(context: APIContext) {
  return caller(context.request, () => context.clientAddress);
}

/** Accepts same-origin JSON only. */
export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.includes("application/json")) return null;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return null;
  const raw = await request.text().catch(() => "");
  if (!raw || raw.length > 20000) return null;
  try {
    const body = JSON.parse(raw);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

export function guarded(handler: (context: APIContext) => Promise<Response>) {
  return async (context: APIContext) => {
    try {
      return await handler(context);
    } catch (error) {
      console.error("Ticketing request failed", context.url.pathname, error instanceof Error ? error.message : "");
      return json({ ok: false, message: "Something went wrong on our side. Please try again in a moment." }, 503);
    }
  };
}
