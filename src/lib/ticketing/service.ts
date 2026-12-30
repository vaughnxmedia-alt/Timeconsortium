import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "../backend/env";
import { FUNNEL_PREVIEW, configChecks, findRelease, isCategory, salesPhase, settingsChecks } from "./catalog.mjs";
import { databaseConfigured, lane, loadState, orderById, orderByToken, readConfig, rpc, type Lane, type Order, type Result, type State } from "./db";
import { emailConfigured, flushEmails, verifyResend } from "./email";
import { TICKET_NOTE_PREFIX, charge, createRefund, findPayment, getPayment, getRefund, locationId, processingFeeCents, squareReady, verifySquare, type Outcome, type SquarePayment, type SquareRefund } from "./square";

export type Check = { id: string; label: string; ok: boolean; required: boolean };
export type Gate = { lane: Lane; phase: "upcoming" | "open" | "closed" | "ended"; checks: Check[]; state: State | null };

let liveCache: { at: number; checks: Check[] } | null = null;

async function liveChecks(fresh: boolean): Promise<Check[]> {
  const ttl = liveCache?.checks.every((c) => c.ok || !c.required) ? 300_000 : 30_000;
  if (!fresh && liveCache && Date.now() - liveCache.at < ttl) return liveCache.checks;
  const [square, resend] = await Promise.all([
    squareReady() ? verifySquare() : Promise.resolve([]),
    emailConfigured() ? verifyResend() : Promise.resolve(null),
  ]);
  const checks = resend ? [...square, resend] : square;
  liveCache = { at: Date.now(), checks };
  return checks;
}

const passing = (checks: Check[]) => checks.every((check) => check.ok || !check.required);

export async function salesGate(options: { full?: boolean } = {}): Promise<Gate> {
  const current = lane();
  const state = await loadState();
  let checks: Check[] = [...configChecks(readConfig), ...settingsChecks(current, state)];
  if (options.full || passing(checks)) checks = [...checks, ...(await liveChecks(Boolean(options.full)))];
  const now = state ? Date.parse(state.server_now) : Date.now();
  const preview = FUNNEL_PREVIEW && current === "production" && Boolean(state?.settings?.funnel_preview);
  const ready = preview ? Boolean(state) : passing(checks);
  return { lane: current, phase: salesPhase(current, state, ready, now, preview) as Gate["phase"], checks, state };
}

/** What the public may see: the current price only, with no sales or inventory figures. */
export function publicOffers(state: State) {
  return state.offers.map((offer) => ({
    category: offer.category,
    status: offer.status,
    release: offer.status === "sold_out" ? null : offer.release,
    priceCents: offer.status === "sold_out" ? null : offer.price_cents,
    max: Math.min(offer.available, state.settings.max_per_order),
  }));
}

export function clean(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : "";
}

export function cleanEmail(value: unknown) {
  const email = clean(value, 200).toLowerCase();
  return /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(email) ? email : "";
}

export function cleanPhone(value: unknown) {
  const phone = clean(value, 30);
  return /^[0-9+().\s-]{7,30}$/.test(phone) ? phone : "";
}

const messages: Record<string, string> = {
  closed: "Ticket sales are not open right now.",
  invalid: "Please check your details and try again.",
  terms: "The ticket terms were updated. Please review them and try again.",
  too_many_holds: "You already have checkouts in progress. Finish one or wait a few minutes.",
  sold_out: "This admission is sold out.",
  price_changed: "The price for this admission has changed. Please review the current price.",
  expired: "Your 10-minute reservation has ended. Please choose your tickets again.",
  not_sold_out: "Tickets are available for this admission.",
};

export function messageFor(result: Result) {
  if (result.code === "quantity") return `Choose between 1 and ${result.max ?? 8} tickets.`;
  if (result.code === "unavailable") {
    return result.available
      ? `Only ${result.available} ${result.available === 1 ? "ticket is" : "tickets are"} available at this price right now.`
      : "The remaining tickets at this price are in other guests’ checkouts. Please check again in a few minutes.";
  }
  return messages[result.code ?? ""] ?? messages.invalid;
}

export async function reserve(input: Record<string, unknown>, previousToken: string) {
  const gate = await salesGate();
  if (gate.phase !== "open" || !gate.state) return { ok: false, code: "closed", message: messages.closed };
  const release = findRelease(input.category, input.release);
  const quantity = input.quantity;
  const firstName = clean(input.firstName, 60);
  const lastName = clean(input.lastName, 60);
  const email = cleanEmail(input.email);
  const phone = cleanPhone(input.phone);
  const requestKey = clean(input.requestKey, 64);
  if (!isCategory(input.category) || !release) return { ok: false, code: "invalid", message: "Choose an admission type." };
  if (typeof quantity !== "number" || !Number.isInteger(quantity)) return { ok: false, code: "invalid", message: "Choose how many tickets you need." };
  if (!firstName || !lastName) return { ok: false, code: "invalid", message: "Enter your first and last name." };
  if (!email) return { ok: false, code: "invalid", message: "Enter a valid email address." };
  if (!phone) return { ok: false, code: "invalid", message: "Enter a valid phone number." };
  if (input.acceptTerms !== true) return { ok: false, code: "invalid", message: "Please accept the ticket terms and refund policy." };
  if (!/^[A-Za-z0-9-]{16,64}$/.test(requestKey)) return { ok: false, code: "invalid", message: messages.invalid };
  if (input.unitCents !== release.priceCents) return { ok: false, code: "price_changed", message: messages.price_changed };

  if (previousToken) await rpc("cancel_hold", { p_env: lane(), p_token: previousToken });
  const result = await rpc<Result>("reserve", {
    p_env: lane(),
    p_input: {
      category: input.category,
      release: release.id,
      unit_cents: release.priceCents,
      quantity,
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      request_key: requestKey,
      terms: typeof input.terms === "string" ? input.terms : "",
    },
  });
  if (!result.ok || !result.order) return { ok: false, code: result.code ?? "invalid", message: messageFor(result) };
  return { ok: true, order: result.order };
}

async function confirm(order: Order, payment: SquarePayment) {
  const matches = payment.location_id === locationId() && payment.reference_id === order.id;
  const result = await rpc<Result>("confirm", {
    p_env: lane(),
    p_id: order.id,
    p_payment: {
      id: payment.id,
      status: payment.status,
      // A foreign location or reference is recorded for review and never issues tickets.
      amount_cents: matches ? payment.amount_money?.amount : -1,
      currency: payment.amount_money?.currency,
      order_id: payment.order_id ?? "",
      receipt_url: payment.receipt_url ?? "",
      processing_fee_cents: matches ? processingFeeCents(payment) : 0,
    },
  });
  if (!result.ok) console.error("Ticket payment needs review", order.reference, result.code);
  else if (!result.duplicate) await flushEmails({ order: order.id });
  return result;
}

async function settle(order: Order, outcome: Outcome) {
  if (outcome.outcome === "completed" && outcome.payment) {
    await confirm(order, outcome.payment);
  } else if (outcome.outcome === "failed") {
    await rpc("fail", { p_env: lane(), p_id: order.id, p_reason: outcome.reason ?? "Payment failed.", p_payment: outcome.payment?.id ?? null });
  } else if (outcome.payment?.id) {
    await rpc("note_payment", { p_env: lane(), p_id: order.id, p_payment: outcome.payment.id });
  }
  return (await orderById(order.id)) ?? order;
}

function fromPayment(payment: SquarePayment): Outcome {
  if (payment.status === "COMPLETED") return { outcome: "completed", payment };
  if (payment.status === "FAILED" || payment.status === "CANCELED") {
    return { outcome: "failed", payment, reason: "The payment was not completed." };
  }
  return { outcome: "uncertain", payment };
}

export async function pay(token: string, source: unknown) {
  if (typeof source !== "string" || !/^[A-Za-z0-9_:.-]{8,512}$/.test(source)) {
    return { ok: false, message: "Please check your card details and try again." };
  }
  const gate = await salesGate();
  if (gate.phase !== "open") return { ok: false, message: messages.closed };
  const begun = await rpc<Result>("begin_payment", { p_env: lane(), p_token: token, p_source: source });
  if (!begun.ok || !begun.order) {
    if (begun.order && ["processing", "paid", "failed"].includes(begun.order.status)) return { ok: true, order: begun.order };
    return { ok: false, message: begun.code === "closed" ? messages.closed : messages.expired };
  }
  const outcome = await charge(begun.order);
  try {
    return { ok: true, order: await settle(begun.order, outcome) };
  } catch (error) {
    // The hold stays in processing and is settled by the webhook or reconciliation.
    console.error("Ticket settlement deferred", begun.order.reference, error instanceof Error ? error.message : "");
    return { ok: true, order: begun.order };
  }
}

/** Resolves an uncertain payment. The seats stay held until Square gives a definite answer. */
export async function reconcile(order: Order): Promise<Order> {
  if (order.status !== "processing" || !squareReady()) return order;
  try {
    let payment = order.square_payment_id ? await getPayment(order.square_payment_id) : await findPayment(order);
    if (payment) return await settle(order, fromPayment(payment));
    if (!order.payment_source) return order;
    // Replaying the identical request with the same idempotency key returns the original result.
    const outcome = await charge(order, true);
    payment = outcome.payment;
    if (outcome.outcome === "uncertain" && !payment) return order;
    return await settle(order, outcome);
  } catch (error) {
    console.error("Ticket reconciliation deferred", order.reference, error instanceof Error ? error.message : "");
    return order;
  }
}

export async function currentOrder(token: string) {
  const order = await orderByToken(token, true);
  if (!order) return null;
  if (order.status === "processing" && order.processing_at && Date.parse(order.server_now) - Date.parse(order.processing_at) > 20_000) {
    const settled = await reconcile(order);
    return { ...settled, payment_source: null };
  }
  return { ...order, payment_source: null };
}

async function recordRefund(refund: SquareRefund, actor = "") {
  const result = await rpc<Result>("record_refund", {
    p_env: lane(),
    p_refund: {
      id: refund.id,
      payment_id: refund.payment_id,
      status: refund.status,
      amount_cents: refund.amount_money?.amount,
      currency: refund.amount_money?.currency,
      reason: refund.reason ?? "",
      actor,
    },
  });
  if (result.ok && result.order) await flushEmails({ order: result.order.id });
  return result;
}

export async function refundOrder(id: string, seats: number, reason: string, actor: string) {
  const order = await orderById(id);
  if (!order || order.kind !== "paid" || order.status !== "paid" || !order.square_payment_id) return "This order cannot be refunded.";
  if (order.refund_pending) return "A refund for this order is already in progress.";
  if (order.square_payment_id.startsWith("sim-")) return "Simulated sales cannot be refunded. Refund a sandbox card purchase instead.";
  const remaining = order.total_cents - order.refunded_cents;
  const open = order.quantity - order.refunded_quantity;
  if (!Number.isInteger(seats) || seats < 1 || seats > open) return `Choose between 1 and ${open} tickets to refund.`;
  const amount = seats === open ? remaining : Math.min(remaining, seats * order.unit_cents);
  const { refund, error } = await createRefund(order, amount, reason);
  if (!refund) return error;
  await recordRefund(refund, actor);
  if (refund.status === "REJECTED" || refund.status === "FAILED") return "Square rejected the refund.";
  return "";
}

export async function reconcileAll() {
  if (squareReady()) {
    const due = await rpc<{ orders: Order[]; refunds: string[] }>("unsettled", { p_env: lane() });
    for (const order of due.orders) await reconcile(order);
    for (const id of due.refunds.slice(0, 20)) {
      try {
        await recordRefund(await getRefund(id));
      } catch (error) {
        console.error("Refund reconciliation deferred", error instanceof Error ? error.message : "");
      }
    }
  }
  return flushEmails({ limit: 25 });
}

type WebhookEvent = { type?: string; data?: { object?: { payment?: SquarePayment; refund?: SquareRefund } } };

/** Returns true when the event belongs to ticketing. Throws so Square retries on transient errors. */
export async function handleWebhook(event: WebhookEvent): Promise<boolean> {
  const type = event.type ?? "";
  const payment = event.data?.object?.payment;
  if (type.startsWith("payment.") && payment?.note?.startsWith(TICKET_NOTE_PREFIX)) {
    if (!squareReady() || !payment.id || !payment.reference_id) return true;
    const order = await orderById(payment.reference_id);
    if (!order) return true;
    const verified = await getPayment(payment.id);
    if (verified.reference_id !== order.id) return true;
    const outcome = fromPayment(verified);
    if (order.status === "processing" || (outcome.outcome === "completed" && order.square_payment_id !== verified.id)) {
      await settle(order, outcome);
    } else if (order.status === "paid" && verified.status === "COMPLETED" && order.square_payment_id === verified.id) {
      await confirm(order, verified);
    } else if (order.mail?.status === "pending") {
      await flushEmails({ order: order.id });
    }
    return true;
  }
  const refund = event.data?.object?.refund;
  if (type.startsWith("refund.") && refund?.id && refund.payment_id) {
    if (!squareReady() || !databaseConfigured()) return true;
    const order = await rpc<Order | null>("get_order", { p_env: lane(), p_payment: refund.payment_id }).catch((error: Error) => {
      if (/could not find the function/i.test(error.message)) return null;
      throw error;
    });
    if (order) await recordRefund(await getRefund(refund.id));
    return true;
  }
  return false;
}

export function cronAuthorized(header: string | null) {
  const secret = env("CRON_SECRET");
  if (secret.length < 16 || !header) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}
