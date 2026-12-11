// ABCAC — pure helpers for the admin Finance and Invoices pages.
//
// No server-only imports, so they can be unit-tested directly. What a row is
// worth is always decided by src/lib/payment-amounts.ts; months and dates are
// Arizona time (src/lib/admin-reports.ts).

import { businessMonth, lastMonths } from "@/lib/admin-reports";
import { isOfflinePayment } from "@/lib/offline-payments";
import { invoicesNotOnPayments, normalizePaymentStatus, paymentAmounts } from "@/lib/payment-amounts";

/** First value of a `?key=` search param, trimmed. */
export function param(raw: string | string[] | undefined): string {
  return ((Array.isArray(raw) ? raw[0] : raw) ?? "").trim();
}

/** Case-insensitive "every word of the search appears somewhere in these fields". */
export function matchesSearch(query: string, fields: (string | null | undefined)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

// ── Payments list ────────────────────────────────────────────────────────────

export const PAYMENT_STATUS_FILTERS = [
  { value: "", label: "Any status" },
  { value: "paid", label: "Paid" },
  { value: "partially_refunded", label: "Partially refunded" },
  { value: "refunded", label: "Refunded" },
  { value: "disputed", label: "In dispute" },
  { value: "dispute_lost", label: "Dispute lost" },
  { value: "failed", label: "Failed" },
] as const;

export const PAYMENT_METHOD_FILTERS = [
  { value: "", label: "Any method" },
  { value: "offline", label: "Offline (check, money order, cash)" },
  { value: "stripe", label: "Card (Stripe)" },
] as const;

export interface PaymentListRow {
  id: string;
  status: string | null;
  mode?: string | null;
  stripe_event_id?: string | null;
  product_name: string | null;
  slug: string | null;
  payment_submission_id: string | null;
}

export interface PayerInfo {
  name: string;
  email: string | null;
  reference: string | null;
}

/** "paid" also matches the older spellings succeeded / completed. */
function statusMatches(rowStatus: string | null, filter: string): boolean {
  if (!filter) return true;
  const status = normalizePaymentStatus(rowStatus);
  if (filter === "paid") return status === "paid" || status === "succeeded" || status === "completed";
  return status === filter;
}

/** Apply the Finance page's search box, status and method filters. Order is kept. */
export function filterPayments<T extends PaymentListRow>(
  payments: readonly T[],
  filters: { q: string; status: string; method: string },
  payerOf: (payment: T) => PayerInfo | undefined,
): T[] {
  return payments.filter((payment) => {
    if (!statusMatches(payment.status, filters.status)) return false;
    const offline = isOfflinePayment(payment);
    if (filters.method === "offline" && !offline) return false;
    if (filters.method === "stripe" && offline) return false;
    const payer = payerOf(payment);
    return matchesSearch(filters.q, [payment.product_name, payment.slug, payer?.name, payer?.email, payer?.reference]);
  });
}

// ── Revenue by month ─────────────────────────────────────────────────────────

interface MoneyDatedRow {
  id?: unknown;
  amount_cents?: unknown;
  refunded_cents?: unknown;
  status?: unknown;
  created_at?: string | null;
  paid_at?: string | null;
  stripe_payment_intent?: unknown;
  stripe_event_id?: unknown;
}

/**
 * Revenue per Arizona-time month for the trailing 12 months, newest first.
 * Payments count in the month they were recorded; an invoice that staff marked
 * paid with no payment row counts in the month it was paid. An invoice whose
 * money is already on a payments row is not counted a second time.
 */
export function revenueByMonth(
  payments: readonly MoneyDatedRow[],
  invoices: readonly MoneyDatedRow[],
  now: Date = new Date(),
): { month: string; totalCents: number }[] {
  const totals = new Map<string, number>();
  const add = (when: string | null | undefined, cents: number) => {
    const month = businessMonth(when);
    if (month && cents > 0) totals.set(month, (totals.get(month) ?? 0) + cents);
  };
  for (const p of payments) add(p.created_at, paymentAmounts(p).collectedCents);
  for (const inv of invoicesNotOnPayments(invoices, payments)) add(inv.paid_at ?? inv.created_at, paymentAmounts(inv).collectedCents);
  return lastMonths(12, now)
    .map((m) => ({ month: m.key, totalCents: totals.get(m.key) ?? 0 }))
    .reverse();
}

// ── Invoices list ────────────────────────────────────────────────────────────

export const INVOICE_STATUS_FILTERS = [
  { value: "", label: "Any status" },
  { value: "unpaid", label: "Unpaid" },
  { value: "paid", label: "Paid" },
  { value: "partially_refunded", label: "Partially refunded" },
  { value: "refunded", label: "Refunded" },
  { value: "disputed", label: "In dispute" },
  { value: "void", label: "Void" },
] as const;

export interface InvoiceListRow {
  invoice_number: string | null;
  description: string | null;
  status: string | null;
  amount_cents: number | null;
}

/** Apply the Invoices page's search box and status filter. Order is kept. */
export function filterInvoices<T extends InvoiceListRow>(
  invoices: readonly T[],
  filters: { q: string; status: string },
  memberOf: (invoice: T) => { name: string; email: string | null } | undefined,
): T[] {
  return invoices.filter((invoice) => {
    if (filters.status) {
      const status = normalizePaymentStatus(invoice.status ?? "unpaid");
      const wanted = filters.status === "void" ? ["void", "voided"] : [filters.status];
      if (!wanted.includes(status)) return false;
    }
    const member = memberOf(invoice);
    return matchesSearch(filters.q, [invoice.invoice_number, invoice.description, member?.name, member?.email]);
  });
}

/** Totals for the invoices on screen: what is still owed, and what was collected (net of refunds). */
export function invoiceTotals(invoices: readonly InvoiceListRow[]): { count: number; unpaidCents: number; collectedCents: number } {
  let unpaidCents = 0;
  let collectedCents = 0;
  for (const invoice of invoices) {
    if (normalizePaymentStatus(invoice.status ?? "unpaid") === "unpaid") unpaidCents += Math.max(0, invoice.amount_cents ?? 0);
    collectedCents += paymentAmounts(invoice).collectedCents;
  }
  return { count: invoices.length, unpaidCents, collectedCents };
}
