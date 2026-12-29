import { Resend } from "resend";
import { boxOfficeDatabase, reservationByToken, type GuestReservation } from "./box-office";
import { renderLetter } from "./letter";
import { env } from "./env";

export const eventDate = (started: string) => new Intl.DateTimeFormat("en-US", {
  dateStyle: "full", timeZone: "America/Chicago",
}).format(new Date(started));

export async function guestTickets(token: string) {
  const order = await reservationByToken(token);
  const db = boxOfficeDatabase();
  if (!order || order.state !== "paid" || !db) return null;
  const { data, error } = await db.from("box_office_tickets").select("attendee,position,qr_token")
    .eq("order_id", order.id).order("position");
  return error ? null : { order, tickets: data ?? [] };
}

export async function sendTicketConfirmation(order: GuestReservation, token: string, attempt = "initial") {
  const sendFrom = env("RESEND_FROM_WELCOME");
  const resendKey = env("RESEND_API_KEY");
  const origin = env("TICKETING_RECEIPT_ORIGIN");
  if (!sendFrom || !resendKey || !origin) return false;
  let base: URL;
  try {
    base = new URL(origin);
    if (base.protocol !== "https:" || base.username || base.password) return false;
  } catch {
    return false;
  }
  const event = order.category.event;
  const letter = renderLetter({
    heading: "Your tickets are confirmed.",
    kicker: event.title,
    placeLine: event.venue,
    paragraphs: [
      `Hello ${order.first_name},`,
      `${eventDate(event.starts_at)} · ${order.category.label} · ${order.quantity} ${order.quantity === 1 ? "ticket" : "tickets"}`,
      `Confirmation ${order.confirmation}`,
      event.arrival_instructions ?? "",
    ].filter(Boolean),
    button: { label: "Open your digital tickets", href: new URL(`/tickets/receipt/${token}`, base).href },
    note: "Keep this private link. It opens the tickets for everyone in your order.",
  });
  const { error } = await new Resend(resendKey).emails.send({
    from: sendFrom, to: order.email, subject: `Your tickets for ${event.title}`,
    text: letter.text, html: letter.html,
  }, { idempotencyKey: `ticket-confirmation/${order.id}/${attempt}` });
  return !error;
}

export async function sendWaitlistInvitations(eventId: string, category: string) {
  const db = boxOfficeDatabase();
  const from = env("RESEND_FROM_WELCOME");
  const key = env("RESEND_API_KEY");
  let origin: URL;
  try {
    origin = new URL(env("TICKETING_RECEIPT_ORIGIN"));
    if (origin.protocol !== "https:" || origin.username || origin.password) return null;
  } catch {
    return null;
  }
  if (!db || !key || !from) return null;
  const admission = await db.from("box_office_categories").select("label,event:box_office_events!inner(slug,title)")
    .eq("id", category).eq("event_id", eventId).maybeSingle();
  if (admission.error || !admission.data) return null;
  const details = admission.data as unknown as { label: string; event: { slug: string; title: string } };
  const { data, error } = await db.from("box_office_waitlist").select("id,name,email,invite_token,invite_expires_at")
    .eq("category_id", category).is("invite_sent_at", null).gt("invite_expires_at", new Date().toISOString())
    .order("created_at").limit(200);
  if (error) return null;

  const resend = new Resend(key);
  let sent = 0;
  for (const invitation of data ?? []) {
    const link = new URL("/tickets", origin);
    link.searchParams.set("event", details.event.slug);
    link.searchParams.set("invite", invitation.invite_token);
    const letter = renderLetter({
      heading: "Tickets have become available.",
      kicker: details.event.title,
      paragraphs: [
        `Hello ${invitation.name},`,
        `${details.label} tickets have been added. Use the same email address you used to join the waitlist.`,
        `This link expires ${new Date(invitation.invite_expires_at).toLocaleString("en-US", { timeZone: "America/Chicago", timeZoneName: "short" })}. Tickets are subject to availability and no payment has been taken.`,
      ],
      button: { label: "View tickets", href: link.href },
    });
    const result = await resend.emails.send({
      from, to: invitation.email, subject: `Waitlist update for ${details.event.title}`,
      html: letter.html, text: letter.text,
    }, { idempotencyKey: `ticket-waitlist/${invitation.invite_token}` }).catch(() => null);
    if (result?.data) {
      const saved = await db.from("box_office_waitlist").update({ invite_sent_at: new Date().toISOString() })
        .eq("id", invitation.id).eq("invite_token", invitation.invite_token);
      if (!saved.error) sent += 1;
    }
  }
  return { sent, pending: (data?.length ?? 0) - sent };
}
