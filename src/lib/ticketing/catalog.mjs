// Approved Reverie & Ember pricing. The database holds the same values and the
// sales gate refuses to open when the two disagree. Prices are final: nothing is added.

export const LAUNCH_AT = "2027-01-01T00:00:00-06:00";
// Temporary owner preview so the purchase funnel can be checked before launch.
// Set this to false and turn off ticketing_settings.funnel_preview to restore the timer.
export const FUNNEL_PREVIEW = true;
export const HOLD_MINUTES = 10;
export const REQUIRED_WEBHOOK_EVENTS = ["payment.created", "payment.updated", "refund.created", "refund.updated"];

export const categories = {
  ga: {
    label: "General Admission",
    releases: [
      { id: "early", label: "Early Bird", priceCents: 4000, inventory: 25 },
      { id: "regular", label: "Regular Release", priceCents: 5000, inventory: 100 },
      { id: "final", label: "Final Release", priceCents: 6500, inventory: 25 },
    ],
  },
  vip: {
    label: "VIP Admission",
    releases: [
      { id: "early", label: "Early Bird", priceCents: 8500, inventory: 10 },
      { id: "regular", label: "Regular Release", priceCents: 10000, inventory: 30 },
      { id: "final", label: "Final Release", priceCents: 12500, inventory: 10 },
    ],
  },
};

export const categoryIds = ["ga", "vip"];

export function isCategory(value) {
  return value === "ga" || value === "vip";
}

export function categoryLabel(id) {
  return isCategory(id) ? categories[id].label : "Admission";
}

export function findRelease(category, release) {
  if (!isCategory(category)) return null;
  return categories[category].releases.find((item) => item.id === release) ?? null;
}

export function releaseLabel(release) {
  return findRelease("ga", release)?.label ?? "";
}

export function catalogTotals(filter = () => true) {
  let inventory = 0;
  let grossCents = 0;
  for (const id of categoryIds) {
    for (const release of categories[id].releases) {
      if (!filter(id, release.id)) continue;
      inventory += release.inventory;
      grossCents += release.priceCents * release.inventory;
    }
  }
  return { inventory, grossCents };
}

export function catalogMatches(rows) {
  if (!Array.isArray(rows) || rows.length !== 6) return false;
  return rows.every((row) => {
    const release = findRelease(row.category, row.release);
    return Boolean(release && release.priceCents === row.price_cents && release.inventory === row.inventory);
  });
}

export const TAX_RATE_BPS = 825;
export const TAX_INCLUDED_NOTICE =
  "Applicable sales tax is included in the advertised ticket price. No additional sales tax or processing fees are added.";

export function includedTaxCents(totalCents, rateBps = TAX_RATE_BPS) {
  const total = Number(totalCents) || 0;
  const rate = Number(rateBps) || 0;
  if (total <= 0 || rate <= 0) return 0;
  return Math.round((total * rate) / (10000 + rate));
}

export function money(cents) {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/** The Vercel production deployment is the only place that uses live inventory. */
export function laneFor(vercelEnv) {
  return vercelEnv === "production" ? "production" : "sandbox";
}

/** Static configuration checks. Each entry names what is missing without revealing values. */
export function configChecks(read) {
  const lane = laneFor(read("VERCEL_ENV"));
  const appId = read("SQUARE_APPLICATION_ID") || read("PUBLIC_SQUARE_APPLICATION_ID");
  const appPrefix = lane === "production" ? "sq0idp-" : "sandbox-sq0idb-";
  const webhookUrl = read("SQUARE_WEBHOOK_NOTIFICATION_URL");
  const checks = [
    {
      id: "database",
      label: "Supabase database credentials",
      ok: Boolean(read("SUPABASE_URL") && (read("SUPABASE_SECRET_KEY") || read("SUPABASE_SERVICE_ROLE_KEY"))),
      required: true,
    },
    {
      id: "square-env",
      label: `SQUARE_ENVIRONMENT is ${lane}`,
      ok: read("SQUARE_ENVIRONMENT") === lane,
      required: true,
    },
    {
      id: "square-app",
      label: `SQUARE_APPLICATION_ID is a ${lane} application ID`,
      ok: appId.startsWith(appPrefix),
      required: true,
    },
    {
      id: "square-keys",
      label: "SQUARE_ACCESS_TOKEN and SQUARE_LOCATION_ID",
      ok: Boolean(read("SQUARE_ACCESS_TOKEN") && read("SQUARE_LOCATION_ID")),
      required: true,
    },
    {
      id: "webhook",
      label: "Square webhook signature key and notification URL",
      ok: Boolean(read("SQUARE_WEBHOOK_SIGNATURE_KEY")) && /^https:\/\/.+\/api\/square-webhook$/.test(webhookUrl),
      required: lane === "production",
    },
    {
      id: "resend",
      label: "Resend API key and sender address",
      ok: read("RESEND_API_KEY").startsWith("re_") && Boolean(read("RESEND_FROM_WELCOME")),
      required: lane === "production",
    },
  ];
  if (lane === "production") {
    checks.push({
      id: "approved",
      label: "TICKETS_SALES_APPROVED=true in Vercel",
      ok: read("TICKETS_SALES_APPROVED") === "true",
      required: true,
    });
    checks.push({
      id: "cron",
      label: "CRON_SECRET for automatic reminders and retries",
      ok: read("CRON_SECRET").length >= 16,
      required: false,
    });
  } else {
    checks.push({
      id: "test-inbox",
      label: "TICKETS_TEST_INBOX for sandbox email",
      ok: Boolean(read("TICKETS_TEST_INBOX")),
      required: false,
    });
  }
  return checks;
}

export function settingsChecks(lane, state) {
  const s = state?.settings;
  const checks = [
    { id: "schema", label: "Ticketing migration applied", ok: Boolean(s), required: true },
    { id: "catalog", label: "Database prices match approved pricing", ok: catalogMatches(state?.catalog), required: true },
  ];
  if (!s) return checks;
  checks.push(
    { id: "capacity", label: "Venue capacity confirmed (200 or more)", ok: Number(s.venue_capacity) >= 200 && Boolean(s.capacity_confirmed), required: true },
    { id: "terms", label: "Ticket terms and refund policy confirmed", ok: Boolean(s.checkout_terms && s.refund_policy && s.policies_confirmed), required: true },
    { id: "tax", label: "Tax treatment confirmed", ok: Boolean(s.tax_treatment && s.tax_confirmed && s.tax_inclusive), required: true },
    { id: "arrival", label: "Arrival instructions", ok: Boolean(s.arrival_instructions), required: false },
  );
  if (lane === "production") {
    checks.push(
      { id: "schedule", label: "Launch scheduled for January 1, 2027, 12:00 AM CST", ok: Date.parse(s.launch_at) === Date.parse(LAUNCH_AT), required: true },
      { id: "email-test", label: "Test email delivered", ok: Boolean(s.email_verified_at), required: true },
    );
  }
  checks.push(
    { id: "owner", label: "Owner approval in the staff dashboard", ok: Boolean(s.approved_at), required: true },
    { id: "running", label: "Sales are not paused", ok: !s.paused, required: true },
  );
  return checks;
}

export function salesPhase(lane, state, ready, now, preview = false) {
  const launch = lane === "production" && !preview ? Date.parse(LAUNCH_AT) : 0;
  if (now < launch) return "upcoming";
  if (state?.settings && now >= Date.parse(state.settings.sales_close_at)) return "ended";
  return ready ? "open" : "closed";
}

/**
 * Classify a Square CreatePayment response.
 * "failed" is only returned when Square definitively took no money.
 * On a replay, an earlier attempt may have succeeded, so only card errors are definitive.
 */
export function classifyPayment(httpStatus, body, replay = false) {
  const payment = body?.payment ?? null;
  if (httpStatus >= 200 && httpStatus < 300) {
    if (payment?.status === "COMPLETED" && payment.id) return { outcome: "completed", payment };
    if (payment?.status === "FAILED" || payment?.status === "CANCELED") {
      return { outcome: "failed", payment, reason: "The payment was not completed." };
    }
    return { outcome: "uncertain", payment };
  }
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  if (!errors.length || httpStatus >= 500 || httpStatus === 408 || httpStatus === 409) {
    return { outcome: "uncertain", payment };
  }
  if (errors.some((error) => error.code === "IDEMPOTENCY_KEY_REUSED")) return { outcome: "uncertain", payment };
  if (errors.every((error) => error.category === "PAYMENT_METHOD_ERROR")) {
    const code = errors[0].code || "";
    const reason =
      code === "INSUFFICIENT_FUNDS"
        ? "The card was declined for insufficient funds."
        : code === "CVV_FAILURE" || code === "INVALID_CARD_DATA" || code === "ADDRESS_VERIFICATION_FAILURE"
          ? "The card details could not be verified."
          : code === "CARD_EXPIRED" || code === "INVALID_EXPIRATION"
            ? "The card has expired."
            : "The card was declined.";
    return { outcome: "failed", payment, reason, declined: true };
  }
  const rejected = errors.every((error) =>
    ["INVALID_REQUEST_ERROR", "AUTHENTICATION_ERROR", "RATE_LIMIT_ERROR"].includes(error.category),
  );
  if (rejected && !replay && !payment) {
    return { outcome: "failed", payment: null, reason: "The payment could not be processed.", declined: false };
  }
  return { outcome: "uncertain", payment };
}

export function csv(rows) {
  return rows
    .map((row) =>
      row
        .map((field) => {
          let value = String(field ?? "");
          if (typeof field === "string" && /^[\s\u0000-\u001f]*[=+\-@]|^[\t\r\n]/.test(value)) value = `'${value}`;
          return `"${value.replace(/"/g, '""')}"`;
        })
        .join(","),
    )
    .join("\r\n");
}

export function summarize(orders) {
  const paid = orders.filter((order) => order.kind === "paid" && order.paid_at);
  const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
  const byCategory = {};
  for (const id of categoryIds) {
    const rows = paid.filter((order) => order.category === id);
    byCategory[id] = {
      sold: sum(rows, (o) => o.quantity - o.refunded_quantity),
      grossCents: sum(rows, (o) => o.total_cents),
    };
  }
  const active = orders.filter((order) => order.status === "paid");
  const passes = active.flatMap((order) => order.passes ?? []).filter((pass) => pass.status !== "void");
  const grossCents = sum(paid, (o) => o.total_cents);
  const refundedCents = sum(paid, (o) => o.refunded_cents);
  const taxCents = sum(paid, (o) => Number(o.tax_cents) || includedTaxCents(o.total_cents));
  const processingFeeCents = sum(paid, (o) => Number(o.processing_fee_cents) || 0);
  return {
    byCategory,
    sold: byCategory.ga.sold + byCategory.vip.sold,
    grossCents,
    taxCents,
    processingFeeCents,
    refundedCents,
    netCents: grossCents - refundedCents - processingFeeCents,
    checkedIn: passes.filter((pass) => pass.status === "checked_in").length,
    expected: passes.length,
  };
}
