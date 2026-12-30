export const prerender = false;

import type { APIRoute } from "astro";
import { caller, note, tooFast, waitMessage } from "../../lib/backend/limit";
import { chooseOwnerPassword, signInWithPassword } from "../../lib/backend/staff";
import { hqReturnPath } from "../../lib/hq/navigation.mjs";

function rejected(back: string, message: string, next: string) {
  const search = new URLSearchParams({ error: message });
  if (next !== "/staff") search.set("next", next);
  if (back !== "/staff") search.set("teams", "1");
  return `${back}?${search}`;
}

export const POST: APIRoute = async ({ request, cookies, redirect, clientAddress }) => {
  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "");
  const password = String(form?.get("password") ?? "");
  const from = String(form?.get("from") ?? "");
  const back = /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?$/.test(from) || from === "/" ? from : "/staff";
  const next = hqReturnPath(form?.get("next"));
  const ip = caller(request, () => clientAddress);
  if (tooFast("staff-login", ip)) return redirect(rejected(back, waitMessage, next));
  if (form?.get("intent") === "choose") {
    const chosen = await chooseOwnerPassword(email, password, String(form.get("confirm") ?? ""), cookies);
    if (!chosen.ok) {
      note("staff-login", ip);
      return redirect(rejected("/staff", chosen.message, next));
    }
    return redirect(next);
  }
  if (!password) {
    note("staff-login", ip);
    return redirect(rejected(back, "Enter your password.", next));
  }
  const signedIn = await signInWithPassword(email, password, cookies);
  if (!signedIn.ok) {
    note("staff-login", ip);
    return redirect(rejected(back, signedIn.message, next));
  }
  return redirect(next);
};
