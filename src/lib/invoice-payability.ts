// ABCAC — can this invoice still be paid in the portal?
//
// `public.invoices.status` is free-text TEXT with DEFAULT 'unpaid'
// (001_initial_schema), and four different surfaces grew their own idea of
// which spellings mean "closed out": the admin member-detail control writes
// "void" (billing-actions.ts), /admin/invoices treats paid/void/voided/
// canceled/cancelled/refunded as closed, the member status chip tolerates
// voided/canceled/cancelled, and "refunded" is a documented invoice state
// (src/lib/renewals.ts, and the webhook's refund handler writes it).
//
// /api/stripe/invoice-checkout held the authoritative list and refused a
// Checkout session for any of them — but /account/invoices decided whether to
// render "Pay Now" from `status !== 'paid'` alone. So a member looking at an
// invoice ABCAC had voided or already refunded was shown a Pay Now button that
// could only ever fail: click it, and the route answers 409
// invoice_not_payable, which the button reports as "Could not start checkout."
// A dead end on a bill the member does not owe.
//
// This is the one definition both of them read, so what the page offers and
// what the route accepts cannot disagree. Pure, so the list is unit-testable
// without Stripe or Supabase (tests/invoice-payability.test.ts).

/**
 * Invoice statuses staff have closed out — these must NEVER be charged, and
 * must never be offered for payment. 'paid' is deliberately NOT in this set:
 * it is handled on its own everywhere (a paid invoice shows a receipt, and the
 * route answers `already_paid` rather than `invoice_not_payable`), and keeping
 * the two apart is what lets the member be told which of the two happened.
 */
export const NON_PAYABLE_INVOICE_STATUSES = [
  "void",
  "voided",
  "canceled",
  "cancelled",
  "refunded",
] as const;

const CLOSED = new Set<string>(NON_PAYABLE_INVOICE_STATUSES);

const normalized = (status: unknown): string =>
  typeof status === "string" ? status.trim().toLowerCase() : "";

/** True when the invoice is closed out and can never be paid online. */
export function isNonPayableInvoiceStatus(status: unknown): boolean {
  return CLOSED.has(normalized(status));
}

/** True when the invoice has been settled. */
export function isPaidInvoiceStatus(status: unknown): boolean {
  return normalized(status) === "paid";
}

/**
 * True when the portal may offer this invoice for payment: not already paid,
 * and not closed out. Everything else — 'unpaid', 'open', 'overdue', 'pending',
 * a blank status, a spelling nobody has met yet — is money the member owes, so
 * it stays payable. A bill the office has issued must not become unpayable
 * because of a status word this file has not been taught.
 */
export function isInvoicePayable(status: unknown): boolean {
  return !isPaidInvoiceStatus(status) && !isNonPayableInvoiceStatus(status);
}
