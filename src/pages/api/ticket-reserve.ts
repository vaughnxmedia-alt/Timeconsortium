export const prerender = false;

import type { APIRoute } from "astro";
import { allowBoxOfficeRequest, boxOfficeEvent, formText, reservationCookie, sandboxTicketCheckout, uuid } from "../../lib/backend/box-office";
import { caller, note, tooFast } from "../../lib/backend/limit";

export const POST: APIRoute = async ({ request, cookies, clientAddress, redirect, url }) => {
  if (!sandboxTicketCheckout()) return new Response(null, { status: 503 });
  const ip = caller(request, () => clientAddress);
  if (tooFast("ticket-reserve", ip)) return new Response("Please wait a few minutes and try again.", { status: 429 });
  note("ticket-reserve", ip);
  const form = await request.formData().catch(() => null);
  if (!form) return new Response("Invalid form.", { status: 400 });
  const slug = formText(form, "event", 80);
  const office = await boxOfficeEvent(slug);
  if (!office) return new Response("Event unavailable.", { status: 404 });
  if (!await allowBoxOfficeRequest(office.db, "reserve", ip)) return new Response("Please wait a few minutes and try again.", { status: 429 });
  const back = `/tickets?event=${encodeURIComponent(slug)}&reservation=unavailable`;
  const firstName = formText(form, "first_name", 100);
  const lastName = formText(form, "last_name", 100);
  const email = formText(form, "email", 254);
  const phone = formText(form, "phone", 40);
  const category = formText(form, "category", 36);
  const release = formText(form, "release", 36);
  const quantity = Number(formText(form, "quantity", 2));
  if (!firstName || !lastName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\+?[\d().\s-]{7,40}$/.test(phone) ||
    !uuid.test(category) || !uuid.test(release) || !Number.isInteger(quantity) || quantity < 1 ||
    quantity > office.event.max_per_order || form.get("terms") !== "yes") {
    return redirect(back, 303);
  }
  const attendees = Array.from({ length: quantity }, (_, i) => formText(form, `attendee_${i + 1}`, 120));
  if (attendees.some((name) => !name)) return redirect(back, 303);

  const campaign = Object.fromEntries(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]
    .map((key) => [key, formText(form, key, 150)]).filter(([, value]) => value));
  const { data, error } = await office.db.rpc("box_office_reserve", {
    p_event: office.event.id, p_category: category, p_release: release, p_attendees: attendees,
    p_guest: {
      first_name: firstName, last_name: lastName, email, phone,
      accepted_terms: formText(form, "terms_version", 20000),
      city: formText(form, "city", 100), region: formText(form, "region", 100), postal_code: formText(form, "postal_code", 20),
      referral: formText(form, "referral", 150), promotion: formText(form, "promotion", 32), invite: formText(form, "invite", 36), marketing_consent: form.get("marketing") === "yes", campaign,
    },
  }).single<{ access_token: string }>();
  if (error || !data?.access_token) return redirect(back, 303);
  cookies.set(reservationCookie, data.access_token, {
    path: "/tickets", httpOnly: true, sameSite: "lax", secure: url.protocol === "https:", maxAge: 3600,
  });
  return redirect("/tickets/checkout", 303);
};
