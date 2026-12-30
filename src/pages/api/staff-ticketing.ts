export const prerender = false;

import type { APIRoute } from "astro";
import { isStaff } from "../../lib/backend/staff";
import { rememberError } from "../../lib/vendor/server";
import { isCategory } from "../../lib/ticketing/catalog.mjs";
import { lane, rpc, uuidPattern, type Result } from "../../lib/ticketing/db";
import { drainEmails, flushEmails, sendTestEmail } from "../../lib/ticketing/email";
import { clean, cleanEmail, cleanPhone, reconcileAll, refundOrder } from "../../lib/ticketing/service";

const ownerOnly = new Set(["refund", "allocate", "revoke", "save", "approve", "pause", "resume", "email_test", "reminders", "arrival", "fill", "fill_most", "reset"]);

const errors: Record<string, string> = {
  no_capacity: "Set the venue capacity before issuing complimentary or sponsor tickets.",
  capacity: "That exceeds the approved venue capacity. The 200 paid tickets stay reserved for buyers.",
  incomplete: "Add the venue capacity, ticket terms, refund policy, and tax treatment first.",
  unconfirmed: "Confirm venue capacity, ticket policies, and tax treatment before approving.",
  email_unverified: "Send a successful test email first.",
  in_progress: "A confirmation was just sent or is already queued.",
  not_found: "That order is no longer available for this action.",
  sold_out: "That category is already sold out.",
};

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  const member = await isStaff(cookies);
  if (!member) return redirect("/staff?next=/staff/tickets");
  if (!member.passwordSet) return redirect("/staff/password");
  const form = await request.formData().catch(() => null);
  if (!form) return redirect("/staff/tickets");
  const raw = (name: string, max = 200) => String(form.get(name) ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
  const intent = raw("intent", 20);
  const id = raw("id", 40);
  const env = lane();
  const actor = member.email;
  const back = (done: string) => redirect(`/staff/tickets?done=${done}`, 303);
  const stop = (message: string) => {
    rememberError(cookies, message);
    return redirect("/staff/tickets", 303);
  };
  const explain = (result: Result) =>
    result.code === "capacity" && result.available !== undefined
      ? `Only ${result.available} complimentary or sponsor seats remain within the venue capacity.`
      : (errors[result.code ?? ""] ?? "That change could not be saved.");

  if (ownerOnly.has(intent) && member.role !== "owner") return stop("Only the owner can do that.");
  if (["refund", "revoke", "resend"].includes(intent) && !uuidPattern.test(id)) return stop(errors.not_found);

  try {
    let result: Result = { ok: true };
    switch (intent) {
      case "resend":
        result = await rpc<Result>("resend", { p_env: env, p_id: id, p_actor: actor });
        if (result.ok) await flushEmails({ order: id });
        break;
      case "sync":
        if ((await reconcileAll()) >= 25) await drainEmails(40_000);
        break;
      case "refund": {
        const problem = await refundOrder(id, Number(raw("seats", 3)), raw("reason", 190), actor);
        if (problem) return stop(problem);
        break;
      }
      case "allocate": {
        const first = clean(raw("firstName"), 60);
        const last = clean(raw("lastName"), 60);
        const email = cleanEmail(raw("email"));
        if (!first || !last || !email) return stop("Enter the guest’s first name, last name, and a valid email.");
        result = await rpc<Result>("allocate", {
          p_env: env,
          p_actor: actor,
          p_input: {
            kind: raw("kind", 20),
            category: raw("category", 5),
            quantity: Number.parseInt(raw("quantity", 3), 10) || 0,
            first_name: first,
            last_name: last,
            email,
            phone: cleanPhone(raw("phone")),
            organization: raw("organization", 120),
            notes: raw("notes", 500),
          },
        });
        if (result.ok && result.order) await flushEmails({ order: result.order.id });
        break;
      }
      case "revoke":
        result = await rpc<Result>("revoke", { p_env: env, p_id: id, p_actor: actor });
        break;
      case "save": {
        const capacity = raw("venue_capacity", 6);
        const max = Number(raw("max_per_order", 2));
        if (capacity && !(Number(capacity) >= 200 && Number.isInteger(Number(capacity)))) return stop("Venue capacity must be at least 200.");
        if (!Number.isInteger(max) || max < 1 || max > 20) return stop("Tickets per order must be between 1 and 20.");
        result = await rpc<Result>("update_settings", {
          p_env: env,
          p_actor: actor,
          p_input: {
            action: "save",
            venue_capacity: capacity,
            max_per_order: String(max),
            checkout_terms: raw("checkout_terms", 5000),
            refund_policy: raw("refund_policy", 3000),
            tax_treatment: raw("tax_treatment", 2000),
            arrival_instructions: raw("arrival_instructions", 2000),
          },
        });
        break;
      }
      case "approve":
        result = await rpc<Result>("update_settings", {
          p_env: env,
          p_actor: actor,
          p_input: {
            action: "approve",
            confirm_capacity: form.get("confirm_capacity") === "on" ? "true" : "",
            confirm_policies: form.get("confirm_policies") === "on" ? "true" : "",
            confirm_tax: form.get("confirm_tax") === "on" ? "true" : "",
          },
        });
        break;
      case "pause":
      case "resume":
        result = await rpc<Result>("update_settings", { p_env: env, p_actor: actor, p_input: { action: intent } });
        break;
      case "arrival":
        result = await rpc<Result>("update_settings", {
          p_env: env,
          p_actor: actor,
          p_input: { action: "arrival", arrival_instructions: raw("arrival_instructions", 2000) },
        });
        break;
      case "email_test":
        if (!(await sendTestEmail(actor))) return stop("The test email could not be sent. Check the Resend settings.");
        result = await rpc<Result>("update_settings", { p_env: env, p_actor: actor, p_input: { action: "email_verified" } });
        break;
      case "reminders": {
        const day = new Date().toISOString().slice(0, 10);
        const campaign = env === "sandbox" ? `staff-${Date.now()}` : `staff-${day}`;
        const queued = await rpc<number>("queue_reminders", { p_env: env, p_campaign: campaign, p_message: raw("message", 2000), p_actor: actor });
        if (!queued) return stop("No reminders to send. Each guest receives at most one staff reminder per day.");
        await drainEmails(45_000);
        break;
      }
      case "fill":
      case "fill_most":
      case "reset": {
        if (env !== "sandbox") return stop("Test tools are only available in the sandbox.");
        const category = raw("category", 5);
        if (intent !== "reset" && !isCategory(category)) return stop("Choose a category.");
        result = await rpc<Result>("sandbox_tool", { p_action: intent, p_category: category, p_actor: actor });
        break;
      }
      default:
        return stop("Unknown action.");
    }
    return result.ok ? back(intent) : stop(explain(result));
  } catch (error) {
    console.error("Staff ticketing action failed", intent, error instanceof Error ? error.message : "");
    return stop("That action could not be completed. Please try again.");
  }
};
