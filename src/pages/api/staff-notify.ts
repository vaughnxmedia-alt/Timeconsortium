export const prerender = false;

import type { APIRoute } from "astro";
import { reverieSlug } from "../../lib/hq/navigation.mjs";
import { lane } from "../../lib/ticketing/db";
import { isStaff, notifySubscribers, rememberError } from "../../lib/vendor/server";

export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  const member = await isStaff(cookies);
  if (!member) return redirect("/staff/subscribers");
  if (!member.passwordSet) return redirect("/staff/password");
  if (lane() !== "production" || (url.searchParams.get("event") ?? reverieSlug) !== reverieSlug) {
    return new Response("Legacy notifications are only available for the live Reverie & Ember list.", {
      status: 404, headers: { "Cache-Control": "private, no-store" },
    });
  }
  const form = await request.formData().catch(() => null);
  if (!form || form.get("confirm") !== "yes") {
    rememberError(cookies, "Confirm that this note should go to everyone on the list.");
    return redirect("/staff/subscribers");
  }

  const result = await notifySubscribers(String(form.get("subject") ?? ""), String(form.get("message") ?? ""));
  if (!result.ok) {
    rememberError(cookies, result.message);
    return redirect("/staff/subscribers");
  }
  return redirect(`/staff/subscribers?sent=${result.sent}&failed=${result.failed}`);
};
