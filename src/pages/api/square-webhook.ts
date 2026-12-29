export const prerender = false;

import type { APIRoute } from "astro";
import { squareSignatureValid } from "../../lib/backend/square";
import { boxOfficeDatabase, reservationByToken, sandboxTicketCheckout, uuid } from "../../lib/backend/box-office";
import { sendTicketConfirmation } from "../../lib/backend/ticket-delivery";
import { env } from "../../lib/backend/env";
import { recordSquareTicket } from "../../lib/backend/orders";
import { completeSquarePayment } from "../../lib/vendor/server";

export const POST: APIRoute = async ({ request }) => {
  const rawBody = await request.text();
  const signature = request.headers.get("x-square-hmacsha256-signature") ?? "";
  const trusted = await squareSignatureValid(rawBody, signature);
  if (!trusted) return new Response(null, { status: 401 });

  let event: {
    type?: string;
    merchant_id?: string;
    data?: {
      object?: {
        refund?: {
          id?: string;
          payment_id?: string;
          location_id?: string;
          status?: string;
          amount_money?: { amount?: number; currency?: string };
        };
        payment?: {
          id?: string;
          status?: string;
          order_id?: string;
          note?: string;
          reference_id?: string;
          location_id?: string;
          amount_money?: { amount?: number; currency?: string };
          processing_fee?: { amount_money?: { amount?: number; currency?: string } }[];
        };
      };
    };
  };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return new Response(null, { status: 400 });
  }

  const refund = event.data?.object?.refund;
  if (["refund.created", "refund.updated"].includes(event.type ?? "") && refund?.status === "COMPLETED" && sandboxTicketCheckout()) {
    if (event.merchant_id !== env("SQUARE_MERCHANT_ID") || refund.location_id !== env("SQUARE_LOCATION_ID")) {
      return new Response(null, { status: 403 });
    }
    if (!refund.id || !refund.payment_id || !Number.isSafeInteger(refund.amount_money?.amount) || !refund.amount_money?.currency) {
      return new Response(null, { status: 400 });
    }
    const db = boxOfficeDatabase();
    if (!db) return new Response(null, { status: 503 });
    const result = await db.rpc("box_office_record_refund", {
      p_payment: refund.payment_id, p_refund: refund.id, p_amount: refund.amount_money.amount, p_currency: refund.amount_money.currency,
    });
    return new Response(null, { status: result.error ? 500 : 200 });
  }

  const payment = event.data?.object?.payment;
  if (payment?.note === "box-office") {
    if (!["payment.created", "payment.updated"].includes(event.type ?? "")) return new Response(null, { status: 200 });
    if (!sandboxTicketCheckout() || !event.merchant_id || event.merchant_id !== env("SQUARE_MERCHANT_ID") ||
      payment.location_id !== env("SQUARE_LOCATION_ID")) return new Response(null, { status: 403 });
    if (!["COMPLETED", "FAILED", "CANCELED"].includes(payment.status ?? "")) return new Response(null, { status: 200 });
    if (!uuid.test(payment.reference_id ?? "") || !payment.id ||
      !Number.isSafeInteger(payment.amount_money?.amount) || !payment.amount_money?.currency) {
      return new Response(null, { status: 400 });
    }
    const db = boxOfficeDatabase();
    if (!db) return new Response(null, { status: 503 });
    const settled = await db.rpc("box_office_settle", {
      p_order: payment.reference_id, p_payment: payment.id, p_status: payment.status,
      p_total: payment.amount_money.amount, p_currency: payment.amount_money.currency,
    });
    if (settled.error) return new Response(null, { status: 500 });

    if (payment.status === "COMPLETED") {
      const fees = Array.isArray(payment.processing_fee) ? payment.processing_fee : [];
      if (fees.length && fees.every(({ amount_money }) =>
        amount_money?.currency === "USD" && Number.isSafeInteger(amount_money.amount)
      )) {
        const total = fees.reduce((sum, { amount_money }) => sum + (amount_money?.amount ?? 0), 0);
        if (Number.isSafeInteger(total) && total >= 0) {
          const saved = await db.from("box_office_orders").update({ provider_fee_cents: total })
            .eq("id", payment.reference_id).eq("provider_payment_id", payment.id);
          if (saved.error) return new Response(null, { status: 503 });
        }
      }
      const { data, error } = await db.from("box_office_orders").select("id,access_token,state,confirmation_sent_at")
        .eq("id", payment.reference_id).single();
      if (error) return new Response(null, { status: 503 });
      if (data.state === "paid" && !data.confirmation_sent_at) {
        const order = await reservationByToken(data.access_token);
        if (!order || !await sendTicketConfirmation(order, data.access_token).catch(() => false)) {
          return new Response(null, { status: 503 });
        }
        const saved = await db.from("box_office_orders").update({ confirmation_sent_at: new Date().toISOString() }).eq("id", data.id);
        if (saved.error) return new Response(null, { status: 503 });
      }
    }
    return new Response(null, { status: 200 });
  }
  if (event.type === "payment.updated" && payment?.status === "COMPLETED") {
    const note = payment.note ?? "";
    if (note.startsWith("ticket:")) {
      await recordSquareTicket({
        paymentId: payment.id ?? "",
        orderId: payment.order_id ?? "",
        note,
        amountCents: Number(payment.amount_money?.amount ?? 0),
        status: payment.status,
      });
    } else {
      await completeSquarePayment({
        orderId: payment.order_id ?? "",
        note,
      });
    }
  }
  return new Response(null, { status: 200 });
};
