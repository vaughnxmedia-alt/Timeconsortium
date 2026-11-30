export const prerender = false;

import type { APIRoute } from "astro";
import { caller, note, tooFast, waitMessage } from "../../lib/backend/limit";
import { chooseOwnerPassword, signInWithPassword } from "../../lib/backend/staff";

function rejected(back: string, message: string) {
  const encoded = encodeURIComponent(message);
  return back === "/staff" ? `/staff?error=${encoded}` : `${back}?teams=1&error=${encoded}`;
}

export const POST: APIRoute = async ({ request, cookies, redirect, clientAddress }) => {
  const form = await request.formData().catch(() => null);
  const email = String(form?.get("email") ?? "");
  const password = String(form?.get("password") ?? "");
  const from = String(form?.get("from") ?? "");
  const back = from.startsWith("/") && !from.startsWith("//") ? from : "/staff";
  const ip = caller(request, () => clientAddress);
  if (tooFast("staff-login", ip)) return redirect(rejected(back, waitMessage));
  if (form?.get("intent") === "choose") {
    const chosen = await chooseOwnerPassword(email, password, String(form.get("confirm") ?? ""), cookies);
    if (!chosen.ok) {
      note("staff-login", ip);
      return redirect(`/staff?error=${encodeURIComponent(chosen.message)}`);
    }
    return redirect("/staff");
  }
  if (!password) {
    note("staff-login", ip);
    return redirect(rejected(back, "Enter your password."));
  }
  const signedIn = await signInWithPassword(email, password, cookies);
  if (!signedIn.ok) {
    note("staff-login", ip);
    return redirect(rejected(back, signedIn.message));
  }
  return redirect("/staff");
};
