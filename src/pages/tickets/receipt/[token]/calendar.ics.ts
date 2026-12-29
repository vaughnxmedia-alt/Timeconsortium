export const prerender = false;

import type { APIRoute } from "astro";
import { guestTickets } from "../../../../lib/backend/ticket-delivery";

const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([;,])/g, "\\$1");
const day = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Chicago" });

export const GET: APIRoute = async ({ params }) => {
  const receipt = await guestTickets(params.token ?? "");
  if (!receipt) return new Response(null, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  const event = receipt.order.category.event;
  const parts = Object.fromEntries(day.formatToParts(new Date(event.starts_at)).map(({ type, value }) => [type, value]));
  const body = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Timeless Consortium//Ticketing//EN", "BEGIN:VEVENT",
    `UID:${receipt.order.id}@timelessconsortium.com`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d{3}/g, "")}`,
    `DTSTART;VALUE=DATE:${parts.year}${parts.month}${parts.day}`,
    `SUMMARY:${escape(event.title)}`, `LOCATION:${escape(event.venue)}`,
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="timeless-event.ics"',
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
};
