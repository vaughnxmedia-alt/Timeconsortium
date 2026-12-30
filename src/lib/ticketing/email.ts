import QRCode from "qrcode";
import { Resend } from "resend";
import { event, eveningPage } from "../../config/site";
import { env } from "../backend/env";
import { renderLetter, type Letter } from "../backend/letter";
import { TAX_INCLUDED_NOTICE, categoryLabel, includedTaxCents, money, releaseLabel } from "./catalog.mjs";
import { guestName, lane, rpc, siteOrigin, type Order, type WaitlistEntry } from "./db";

type Queued = {
  id: string;
  kind: "confirmation" | "refund" | "waitlist" | "reminder";
  recipient: string;
  payload: { amount_cents?: number; quantity?: number; full?: boolean; message?: string };
  order: Order | null;
  waitlist: WaitlistEntry | null;
  arrival: string;
};

type Attachment = { filename: string; content: string; contentId: string; contentType: string };
type Message = { subject: string; letter: Letter; attachments: Attachment[] };

const fallbackArrival = `Arrival begins at approximately ${eveningPage.itinerary[0].time}. Have your digital ticket ready on your phone for check-in.`;
const brand = { kicker: event.kicker, placeLine: event.placeLine };

export function emailConfigured() {
  return env("RESEND_API_KEY").startsWith("re_") && Boolean(env("RESEND_FROM_WELCOME"));
}

function mailbox(value: string) {
  return (value.match(/<([^>]+)>/)?.[1] ?? value).trim();
}

export function qrPng(code: string) {
  return QRCode.toBuffer(code, { width: 400, margin: 3, errorCorrectionLevel: "M" });
}

export function qrDataUrl(code: string) {
  return QRCode.toDataURL(code, { width: 320, margin: 3, errorCorrectionLevel: "M" });
}

function ticketsUrl(order: Order) {
  return `${siteOrigin()}/tickets/order/${order.access_token}`;
}

function count(n: number) {
  return `${n} ${n === 1 ? "ticket" : "tickets"}`;
}

function paragraphs(value: string) {
  return value.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
}

export async function compose(item: Queued): Promise<Message | null> {
  const test = lane() === "sandbox";
  const tag = test ? "[TEST] " : "";
  const warning = test ? ["This is a sandbox test. These tickets are not valid for admission."] : [];

  if (item.kind === "waitlist" && item.waitlist) {
    const label = categoryLabel(item.waitlist.category);
    return {
      subject: `${tag}You’re on the ${label} waitlist for ${event.name}`,
      attachments: [],
      letter: {
        ...brand,
        heading: "You’re on the waitlist.",
        paragraphs: [
          ...warning,
          `Hello ${item.waitlist.name},`,
          `${label} for ${event.name} is sold out. We’ve saved your place on the waitlist for ${count(item.waitlist.quantity)} and will write if tickets become available.`,
        ],
        button: { label: "Explore the Evening", href: `${siteOrigin()}${event.path}` },
        note: `You’re receiving this because you joined the ${event.name} waitlist. A waitlist place is not a ticket.`,
      },
    };
  }

  const order = item.order;
  if (!order) return null;
  const hello = `Hello ${order.first_name},`;

  if (item.kind === "refund") {
    const seats = item.payload.quantity ?? 0;
    return {
      subject: `${tag}Refund confirmation for ${event.name} (${order.reference})`,
      attachments: [],
      letter: {
        ...brand,
        heading: "Your refund has been issued.",
        paragraphs: [
          ...warning,
          hello,
          `We’ve refunded ${money(item.payload.amount_cents ?? 0)} to your original payment method. Your bank may take several business days to show it.`,
          item.payload.full
            ? "The tickets in this order are no longer valid for admission."
            : seats
              ? `${count(seats)} from this order ${seats === 1 ? "is" : "are"} no longer valid. Your remaining tickets are unchanged.`
              : "Your tickets remain valid.",
        ],
        details: [
          { label: "Order reference", value: order.reference },
          { label: "Refunded", value: money(item.payload.amount_cents ?? 0) },
          { label: "Original total", value: money(order.total_cents) },
        ],
        note: "Reply to this email if you have a question about your refund.",
      },
    };
  }

  if (order.status !== "paid") return null;
  const live = order.passes.filter((pass) => pass.status !== "void");
  const label = categoryLabel(order.category);

  if (item.kind === "reminder") {
    return {
      subject: `${tag}${event.name} is almost here`,
      attachments: [],
      letter: {
        ...brand,
        preview: `Arrival details for ${event.dateLabel}.`,
        heading: "We’ll see you soon.",
        paragraphs: [...warning, hello, ...paragraphs(item.payload.message ?? ""), ...paragraphs(item.arrival || fallbackArrival)],
        details: [
          { label: "Date", value: event.dateLabel },
          { label: "Location", value: `${event.venue}, ${event.city}` },
          { label: "Admission", value: `${count(live.length)} · ${label}` },
          { label: "Order reference", value: order.reference },
        ],
        button: { label: "Open your tickets", href: ticketsUrl(order) },
        note: `You’re receiving this because you hold tickets to ${event.name}.`,
      },
    };
  }

  const attachments: Attachment[] = [];
  const passes = [];
  for (const pass of live) {
    const contentId = `pass-${pass.position}`;
    attachments.push({
      filename: `ticket-${pass.position}.png`,
      content: (await qrPng(pass.code)).toString("base64"),
      contentId,
      contentType: "image/png",
    });
    passes.push({
      title: `${test ? "TEST · " : ""}${label}`,
      caption: `${guestName(order)} · Ticket ${pass.position} of ${order.quantity}`,
      code: pass.code,
      image: `cid:${contentId}`,
    });
  }
  const paid = order.kind === "paid";
  const purchased = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "America/Chicago" }).format(
    new Date(order.paid_at ?? order.created_at),
  );
  return {
    subject: `${tag}Your tickets for ${event.name} (${order.reference})`,
    attachments,
    letter: {
      ...brand,
      preview: `Your ${count(live.length)} for ${event.dateLabel} ${live.length === 1 ? "is" : "are"} confirmed.`,
      heading: "Your evening is confirmed.",
      paragraphs: [
        ...warning,
        hello,
        paid
          ? `Thank you. Your payment was received and your ${live.length === 1 ? "ticket is" : "tickets are"} below.`
          : `Timeless Consortium has reserved ${count(live.length)} for you${order.organization ? ` with ${order.organization}` : ""}.`,
        ...paragraphs(item.arrival || fallbackArrival),
      ],
      details: [
        { label: "Order reference", value: order.reference },
        { label: "Event", value: event.name },
        { label: "Date", value: event.dateLabel },
        { label: "Location", value: `${event.venue}, ${event.city}` },
        { label: "Admission", value: paid ? `${label} · ${releaseLabel(order.release)}` : `${label} · ${order.kind === "sponsor" ? "Sponsor" : "Complimentary"}` },
        ...(paid
          ? [
              { label: "Purchased", value: purchased },
              { label: "Tickets", value: `${order.quantity} × ${money(order.unit_cents)}` },
              { label: "Total paid", value: `${money(order.total_cents)} USD` },
              { label: "Sales tax included", value: money(order.tax_cents || includedTaxCents(order.total_cents)) },
            ]
          : [{ label: "Tickets", value: String(order.quantity) }]),
      ],
      passes,
      button: { label: "Open your tickets", href: ticketsUrl(order) },
      note: paid ? `${TAX_INCLUDED_NOTICE} Each QR code admits one guest once. Keep this email private.` : "Each QR code admits one guest once. Keep this email private.",
    },
  };
}

async function deliver(to: string, message: Message, idempotencyKey: string) {
  const from = env("RESEND_FROM_WELCOME");
  const rendered = renderLetter(message.letter);
  const { data, error } = await new Resend(env("RESEND_API_KEY")).emails.send(
    {
      from,
      to,
      replyTo: mailbox(env("RESEND_FROM_OFFICE") || from),
      subject: message.subject,
      html: rendered.html,
      text: rendered.text,
      attachments: message.attachments.length ? message.attachments : undefined,
    },
    { idempotencyKey },
  );
  if (error) throw new Error(error.message);
  return data?.id ?? "";
}

async function finish(id: string, status: string, provider = "", error = "") {
  await rpc("finish_email", { p_id: id, p_status: status, p_provider: provider, p_error: error });
}

/** Sends queued mail. Never throws: a mail problem must not undo a confirmed payment. */
export async function flushEmails(filter: { order?: string; waitlist?: string; limit?: number } = {}) {
  let sent = 0;
  try {
    const batch = await rpc<Queued[]>("claim_emails", {
      p_env: lane(),
      p_order: filter.order ?? null,
      p_waitlist: filter.waitlist ?? null,
      p_limit: filter.limit ?? 10,
    });
    for (const [index, item] of batch.entries()) {
      // Sandbox mail only ever goes to the authorized test inbox.
      const to = lane() === "sandbox" ? env("TICKETS_TEST_INBOX") : item.recipient;
      try {
        if (!to) {
          await finish(item.id, "skipped", "", "No TICKETS_TEST_INBOX configured");
          continue;
        }
        if (!emailConfigured()) {
          await finish(item.id, lane() === "sandbox" ? "skipped" : "failed", "", "Resend is not configured");
          continue;
        }
        const message = await compose(item);
        if (!message) {
          await finish(item.id, "skipped", "", "No longer applicable");
          continue;
        }
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, 550));
        await finish(item.id, "sent", await deliver(to, message, `ticketing/${item.id}`));
        sent += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Send failed";
        console.error("Ticket email failed", item.kind, reason);
        await finish(item.id, "failed", "", reason).catch(() => undefined);
      }
    }
  } catch (error) {
    console.error("Ticket email queue unavailable", error instanceof Error ? error.message : "");
  }
  return sent;
}

/** Keeps sending queued mail until the queue is empty or the time budget runs out. */
export async function drainEmails(budgetMs: number) {
  const started = Date.now();
  let sent = 0;
  while (Date.now() - started < budgetMs) {
    const count = await flushEmails({ limit: 10 });
    sent += count;
    if (count < 10) break;
    await new Promise((resolve) => setTimeout(resolve, 550));
  }
  return sent;
}

export async function sendTestEmail(to: string) {
  if (!emailConfigured()) return false;
  const recipient = lane() === "sandbox" ? env("TICKETS_TEST_INBOX") : to;
  if (!recipient) return false;
  try {
    await deliver(
      recipient,
      {
        subject: `Ticket email test for ${event.name}`,
        attachments: [],
        letter: {
          ...brand,
          heading: "Ticket email is working.",
          paragraphs: ["This test confirms that ticket confirmations can be sent from this address."],
        },
      },
      `ticketing-test/${Date.now()}`,
    );
    return true;
  } catch (error) {
    console.error("Ticket test email failed", error instanceof Error ? error.message : "");
    return false;
  }
}

export async function verifyResend() {
  const domain = mailbox(env("RESEND_FROM_WELCOME")).split("@")[1]?.toLowerCase() ?? "";
  const required = lane() === "production";
  const base = (!env("VERCEL") && env("RESEND_BASE_URL")) || "https://api.resend.com";
  try {
    const response = await fetch(`${base}/domains`, {
      headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}` },
      signal: AbortSignal.timeout(6000),
    });
    const body = (await response.json().catch(() => ({}))) as { name?: string; data?: { name: string; status: string }[] };
    // Sending-only keys cannot list domains. The delivered test email covers that case.
    if (body.name === "restricted_api_key") {
      return { id: "resend-live", label: "Resend key accepted (sending-only key; domain status is covered by the test email)", ok: true, required };
    }
    const verified = response.ok && Boolean(body.data?.some((d) => d.name.toLowerCase() === domain && d.status === "verified"));
    return { id: "resend-live", label: "Resend sending domain is verified", ok: verified, required };
  } catch {
    return { id: "resend-live", label: "Resend could not be reached", ok: false, required };
  }
}
