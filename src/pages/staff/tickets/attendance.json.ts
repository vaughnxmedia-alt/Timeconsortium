export const prerender = false;

import type { APIRoute } from "astro";
import { boxOfficeEvent, featuredTicketEvent } from "../../../lib/backend/box-office";
import { isStaff } from "../../../lib/backend/staff";

export const GET: APIRoute = async ({ cookies, url }) => {
  const headers = { "Cache-Control": "private, no-store", "Content-Type": "application/json" };
  const member = await isStaff(cookies);
  if (!member?.passwordSet) return new Response(null, { status: 403, headers });
  const office = await boxOfficeEvent(url.searchParams.get("event") || featuredTicketEvent);
  if (!office) return new Response(null, { status: 404, headers });
  const { data, error } = await office.db.rpc("box_office_attendance", { p_event: office.event.id });
  if (error) return new Response(null, { status: 503, headers });
  return new Response(JSON.stringify(data), { headers });
};
