import type { APIRoute } from "astro";
import { isStaff } from "../../lib/backend/staff";
import { governanceChange } from "../../lib/hq/governance";

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  const headers = { "Cache-Control": "private, no-store" };
  if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403, headers });
  const member = await isStaff(cookies);
  if (!member?.passwordSet || member.role !== "owner") return new Response("Forbidden", { status: 403, headers });
  const form = await request.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400, headers });
  const destination = form.get("intent") === "retention.update" ? "/staff/privacy/retention" : "/staff/privacy";
  const result = await governanceChange(form, member.id).catch(() => "unavailable");
  return redirect(`${destination}?result=${result}`, 303);
};
