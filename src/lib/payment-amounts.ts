// ABCAC — the one place that says how much money a `payments` or `invoices`
// row is worth.
//
// The Stripe webhook records refunds and disputes on the row that was paid
// (migration 057): `status` moves to partially_refunded / refunded / disputed /
// dispute_lost and `refunded_cents` holds the cumulative amount sent back.
// Finance, Reports, the AI Agent analytics and the CSV export all sum these
// rows; they call this module so the rule cannot drift between screens.
//
// Pure: no Supabase, no I/O. Rows are read loosely (unknown fields) because the
// callers hold differently-shaped rows and the status column is free text.
//
// The rule, per row:
//   paid (also the legacy spellings succeeded / completed)
//                         → collected = amount − refunded
//   partially_refunded    → collected = amount − refunded
//   refunded              → collected = 0, refunded = the whole amount
//   disputed              → collected = 0, the unrefunded part is "in dispute"
//   dispute_lost          → collected = 0, the unrefunded part is "lost"
//   failed, subscription_cancelled, unpaid, void, anything else
//                         → collected = 0 (no money arrived)
//
// A refund is netted against the row it belongs to, so it lowers the revenue of
// the month the payment was made in; the refund's own date is not stored.

export interface MoneyRow {
  amount_cents?: unknown;
  refunded_cents?: unknown;
  status?: unknown;
}

export type MoneyBucket =
  /** Money arrived and (some of) it is still held. */
  | "collected"
  /** Fully refunded. */
  | "refunded"
  /** A chargeback is open; the outcome is not known yet. */
  | "disputed"
  /** A chargeback was lost; the money went back to the cardholder. */
  | "dispute_lost"
  /** No money arrived (failed charge, ledger entry, unpaid or void invoice…). */
  | "none";

export interface PaymentAmounts {
  bucket: MoneyBucket;
  /** The amount charged (amount_cents, never negative). 0 when no money arrived. */
  grossCents: number;
  /** Cumulative amount refunded, clamped to 0…gross. */
  refundedCents: number;
  /** gross − refunded: what was charged and not refunded, whatever became of it. */
  netCents: number;
  /** What counts as revenue: net for collected rows, otherwise 0. */
  collectedCents: number;
  /** Unrefunded amount held up by an open dispute. */
  inDisputeCents: number;
  /** Unrefunded amount lost to a closed dispute. */
  disputeLostCents: number;
  /** True when the row is a settled sale (counted in "paid transactions"). */
  countsAsRevenue: boolean;
}

const SETTLED = new Set(["paid", "succeeded", "completed"]);
const REVERSED = new Set(["refunded", "partially_refunded", "disputed", "dispute_lost"]);

function cents(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** Statuses are stored lower snake_case; tolerate case and spaces. */
export function normalizePaymentStatus(status: unknown): string {
  return typeof status === "string" ? status.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
}

/** True for a status the Stripe webhook wrote after a refund or dispute. */
export function isReversedStatus(status: unknown): boolean {
  return REVERSED.has(normalizePaymentStatus(status));
}

const NOTHING: PaymentAmounts = {
  bucket: "none",
  grossCents: 0,
  refundedCents: 0,
  netCents: 0,
  collectedCents: 0,
  inDisputeCents: 0,
  disputeLostCents: 0,
  countsAsRevenue: false,
};

/** Gross / refunded / net / revenue for one payments or invoices row. */
export function paymentAmounts(row: MoneyRow | null | undefined): PaymentAmounts {
  if (!row) return NOTHING;
  const status = normalizePaymentStatus(row.status);
  const gross = cents(row.amount_cents);
  const recorded = Math.min(cents(row.refunded_cents), gross);

  if (SETTLED.has(status) || status === "partially_refunded") {
    const net = gross - recorded;
    return { ...NOTHING, bucket: "collected", grossCents: gross, refundedCents: recorded, netCents: net, collectedCents: net, countsAsRevenue: true };
  }
  if (status === "refunded") {
    // The status is the authority: a fully refunded row is worth nothing even
    // if refunded_cents is missing (column not migrated yet) or short.
    return { ...NOTHING, bucket: "refunded", grossCents: gross, refundedCents: gross };
  }
  if (status === "disputed") {
    const net = gross - recorded;
    return { ...NOTHING, bucket: "disputed", grossCents: gross, refundedCents: recorded, netCents: net, inDisputeCents: net };
  }
  if (status === "dispute_lost") {
    const net = gross - recorded;
    return { ...NOTHING, bucket: "dispute_lost", grossCents: gross, refundedCents: recorded, netCents: net, disputeLostCents: net };
  }
  return NOTHING;
}

export interface MoneyTotals {
  /** Settled sales (paid or partially refunded). */
  count: number;
  grossCents: number;
  refundedCents: number;
  /** Revenue: net of refunds, excluding disputed and lost amounts. */
  collectedCents: number;
  inDisputeCents: number;
  disputeLostCents: number;
}

/** Add up a list of rows under the rule above. */
export function sumPaymentAmounts(rows: readonly MoneyRow[]): MoneyTotals {
  const totals: MoneyTotals = { count: 0, grossCents: 0, refundedCents: 0, collectedCents: 0, inDisputeCents: 0, disputeLostCents: 0 };
  for (const row of rows) {
    const a = paymentAmounts(row);
    if (a.countsAsRevenue) totals.count += 1;
    totals.grossCents += a.grossCents;
    totals.refundedCents += a.refundedCents;
    totals.collectedCents += a.collectedCents;
    totals.inDisputeCents += a.inDisputeCents;
    totals.disputeLostCents += a.disputeLostCents;
  }
  return totals;
}

/**
 * True when an invoice's money is already on a `payments` row. Paying an
 * invoice through Stripe checkout writes a payments row AND stamps the invoice
 * (the webhook stores the payment intent, payment reconciliation the session
 * id), so a screen that adds payments and invoices together must skip these
 * invoices or it counts the same money — and the same refund — twice. Invoices
 * staff marked paid by hand carry no Stripe reference and still count.
 */
export function invoiceSettledByPayment(invoice: { stripe_payment_intent?: unknown } | null | undefined): boolean {
  const ref = invoice?.stripe_payment_intent;
  return typeof ref === "string" && ref.trim() !== "";
}

/**
 * `payments.stripe_event_id` of a payment staff recorded offline (check, money
 * order, cash) against an invoice: "offline:invoice:<invoice id>" — written by
 * src/lib/offline-payments.ts, which also marks that invoice paid.
 */
const OFFLINE_INVOICE_EVENT_PREFIX = "offline:invoice:";

/**
 * The invoices to add ON TOP of the payments ledger when a screen totals both
 * tables. Leaves out every invoice whose money is already a payments row:
 *   - paid through Stripe (the invoice carries a Stripe reference), or
 *   - settled by an offline payment recorded against it.
 * What is left are invoices staff marked paid by hand with no payment recorded.
 */
export function invoicesNotOnPayments<T extends { id?: unknown; stripe_payment_intent?: unknown }>(
  invoices: readonly T[],
  payments: readonly { stripe_event_id?: unknown }[],
): T[] {
  const paidOffline = new Set<string>();
  for (const p of payments) {
    const key = p.stripe_event_id;
    if (typeof key === "string" && key.startsWith(OFFLINE_INVOICE_EVENT_PREFIX)) {
      paidOffline.add(key.slice(OFFLINE_INVOICE_EVENT_PREFIX.length));
    }
  }
  return invoices.filter(
    (inv) => !invoiceSettledByPayment(inv) && !(typeof inv.id === "string" && paidOffline.has(inv.id)),
  );
}

/**
 * Stripe invoice ids that were eventually paid. A declined subscription renewal
 * leaves a `failed` row keyed by the Stripe invoice id; when Stripe's retry
 * succeeds a second, `paid` row arrives under the same id. The failed row stays
 * (worth 0) — this lets a screen label it "failed — later paid".
 */
export function settledReferences(rows: readonly { status?: unknown; stripe_session_id?: unknown }[]): Set<string> {
  const refs = new Set<string>();
  for (const row of rows) {
    const ref = row.stripe_session_id;
    if (typeof ref !== "string" || ref === "") continue;
    const status = normalizePaymentStatus(row.status);
    if (SETTLED.has(status) || REVERSED.has(status)) refs.add(ref);
  }
  return refs;
}

/** True for a failed renewal row whose Stripe invoice was paid by a later attempt. */
export function isFailedLaterPaid(
  row: { status?: unknown; stripe_session_id?: unknown },
  settled: Set<string>,
): boolean {
  return (
    normalizePaymentStatus(row.status) === "failed" &&
    typeof row.stripe_session_id === "string" &&
    settled.has(row.stripe_session_id)
  );
}
