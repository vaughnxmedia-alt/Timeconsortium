import type { APIRoute } from "astro";
import { CONSENT_COOKIE, SESSION_COOKIE, VISITOR_COOKIE, attribution, geography, publicPage, uuid } from "../../lib/analytics/model.mjs";
import { analyticsBackend } from "../../lib/analytics/service";

export const prerender = false;
const limit = 2048;
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const empty = (status: number) => new Response(null, { status, headers });

async function payload(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const data: unknown = JSON.parse(text + decoder.decode());
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export const POST: APIRoute = async ({ request, url, cookies }) => {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== url.origin || (fetchSite && fetchSite !== "same-origin")) return empty(403);
  if (cookies.get(CONSENT_COOKIE)?.value !== "allow" || request.headers.get("sec-gpc") === "1") return empty(403);
  if (/(?:bot\b|crawler|spider|slurp|headlesschrome)/i.test(request.headers.get("user-agent") ?? "")) return empty(403);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return empty(415);
  const data = await payload(request);
  const page = typeof data?.id === "string" && uuid.test(data.id) ? data.id : "";
  if (!data || !page) return empty(400);
  const sessionCookie = cookies.get(SESSION_COOKIE)?.value ?? "";
  const session = uuid.test(sessionCookie) ? sessionCookie : null;
  const backend = analyticsBackend();
  if (backend.state !== "ready") return empty(503);
  const { lane, client } = backend.data;
  try {
    if (data.kind === "view") {
      const route = typeof data.path === "string" ? publicPage(data.path) : null;
      if (!route) return empty(400);
      const entry = attribution(data, url.hostname);
      const location = geography(request.headers, lane === "preview");
      const browser = cookies.get(VISITOR_COOKIE)?.value ?? "";
      const { data: id, error } = await client.rpc("tc_visitor_start_identified", {
        p_lane: lane, p_session: session, p_page: page, p_path: route.path, p_event: route.event,
        p_channel: entry.channel, p_referrer: entry.referrer, p_source: entry.source,
        p_medium: entry.medium, p_campaign: entry.campaign, p_country: location.country, p_region: location.region,
        p_visitor: uuid.test(browser) ? browser : null,
      });
      if (error) return empty(503);
      return typeof id === "string" && uuid.test(id) ? Response.json({ session: id }, { headers }) : empty(429);
    }
    if (data.kind !== "active" || typeof data.seconds !== "number" || !Number.isInteger(data.seconds)
      || data.seconds < 1 || data.seconds > 1800) return empty(400);
    if (!session) return empty(409);
    const { data: saved, error } = await client.rpc("tc_visitor_active", {
      p_lane: lane, p_session: session, p_page: page, p_seconds: data.seconds,
    });
    return empty(error ? 503 : saved ? 204 : 409);
  } catch {
    return empty(503);
  }
};
