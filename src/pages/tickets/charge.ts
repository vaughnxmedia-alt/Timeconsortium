export const prerender = false;

import type { APIRoute } from "astro";
import { SquareError } from "square";
import { type GuestReservation, boxOfficeDatabase, formText, orderTotal, reservationCookie, sandboxTicketCheckout, uuid } from "../../lib/backend/box-office";
import { env } from "../../lib/backend/env";
import { squareClient } from "../../lib/backend/square";

export const POST: APIRoute = async ({ request, cookies, redirect }) => {
  if (!sandboxTicketCheckout()) return new Response(null, { status: 503 });
  const db = boxOfficeDatabase();
  const access = cookies.get(reservationCookie)?.value ?? "";
  const form = await request.formData().catch(() => null);
  const source = form ? formText(form, "source", 512) : "";
  if (!db || !uuid.test(access) || !source) return new Response("Invalid checkout.", { status: 400 });
  const result = await db.rpc("box_office_start_payment", { p_token: access }).single<GuestReservation>();
  if (result.error || !result.data) return redirect("/tickets/checkout", 303);
  const order = result.data;

  try {
    await squareClient().payments.create({
      idempotencyKey: order.id,
      sourceId: source,
      locationId: env("SQUARE_LOCATION_ID"),
      amountMoney: { amount: BigInt(orderTotal(order)), currency: "USD" },
      referenceId: order.id,
      buyerEmailAddress: order.email,
      note: "box-office",
      autocomplete: true,
    });
    // The verified webhook is the only path that issues tickets.
  } catch (error) {
    // A declared card error is a definitive rejection. Network or server errors
    // can arrive after Square accepted the request and must retain the inventory.
    const errors = error instanceof SquareError ? error.errors : [];
    const rejected = errors.length && errors.every(({ category }) => category === "PAYMENT_METHOD_ERROR");
    if (rejected) {
      await db.from("box_office_orders").update({ state: "failed" }).eq("id", order.id).eq("state", "processing");
    }
  }
  return redirect("/tickets/checkout", 303);
};
