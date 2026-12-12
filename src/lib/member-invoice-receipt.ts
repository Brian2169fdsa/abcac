// ABCAC — WHEN A MEMBER MAY BE HANDED A RECEIPT FOR AN INVOICE, one rule, one
// place.
//
// ── The defect ───────────────────────────────────────────────────────────────
// `ReceiptDownload` opens a printable, branded ABCAC document stamped PAID. On
// /account/invoices the *Payments* table was taught provenance in #205 (it runs
// every row through `memberVisiblePayments`, so a fabricated row never reaches
// the receipt control at all), but the *Invoices* table on the same page was
// gated on `status === "paid"` and nothing else.
//
// A status column says the invoice is closed out. It says nothing about whether
// money ever arrived. So a paid invoice carrying a reference that no payment
// provider could have issued produced, for the member, a financial document
// from a certification board asserting a payment that never happened — and a
// printed receipt outlives the conversation about where the row came from.
//
// SCOPE, honestly. The 63 fabricated `cs_demo_…` rows the owner has decided to
// keep are in `public.payments`, NOT in `invoices`, and no current write path
// stamps a fabricated reference onto an invoice: /api/stripe/invoice-checkout
// stamps the real session id and the webhook stamps the real payment intent.
// Production has no demo invoices. The defect is that a member-facing financial
// document had no provenance test at all, which is a missing guard on the one
// surface where it matters most — the member has no second way to find out that
// a receipt they are holding is worthless.
//
// ── THE RULE, which is not new ───────────────────────────────────────────────
// This delegates to `isFabricatedPayment` / `paymentProvenance`
// (src/lib/figures.ts), the SAME rule every revenue figure and both visibility
// rules read, rather than matching `cs_demo_` here. A `cs_demo_` blocklist
// would miss the next flavour of fake, and a `cs_live_`/`cs_test_`-only
// allowlist would be worse: it would start refusing receipts for real money,
// because the historical charges are `ch_…` and subscription renewals are
// `in_…`. The grammar of a real id lives in `REAL_STRIPE_ID_PREFIXES` and the
// seeder-marker veto lives beside it.
//
//   • a real reference — receipt offered. The member paid through the portal.
//   • NO reference at all — receipt OFFERED. See the decision note below.
//   • a reference no provider could have issued — REFUSED, in words.
//
// WHICH COLUMNS. `invoices` carries two of the four id columns the rule reads:
// `stripe_payment_intent` (migration 001, live in production) and
// `stripe_session_id` (migration 068, NOT yet applied, so `select("*")` does
// not return it there yet). The absent two contribute no evidence, which is
// exactly why the rule is written to read whichever columns are present instead
// of demanding all four. Nothing here needs the query to change.
//
// WHY NOT `invoiceSettledThroughStripe`. That predicate (src/lib/figures.ts)
// answers a different question — "does this invoice also have a `payments` row,
// so adding it to a total would double-count?" — and it is false for every
// invoice an admin marked paid by hand. Gating a receipt on it would refuse
// every office cheque.
//
// ── DECISION: an invoice with no reference at all keeps its receipt ──────────
// That is the office cheque, recorded by hand by staff. Three reasons, and they
// all point the same way:
//
//   1. `memberTotalPaidCents` already counts exactly that invoice as money
//      received (it is the ONLY kind of invoice it counts). Printing a total
//      that includes the money while refusing the document for it would be the
//      two halves of one page disagreeing.
//   2. The failure costs are not symmetric, which is the same asymmetry
//      src/lib/member-payment-visibility.ts settled for `payments` rows:
//      refusing a receipt for money someone really paid takes their only proof
//      away and leaves no trace that anything is missing. Offering a receipt
//      for a reference we cannot account for asserts something false. Only the
//      second is positive evidence of a problem, so only the second is acted
//      on.
//   3. It matches the admin console's answer for the same row (#223), and the
//      member and staff screens for one invoice must not disagree about whether
//      a receipt exists.
//
// The member's obligation is in fact STRONGER than staff's here: staff can look
// the payment up elsewhere, and the member cannot. So "no evidence either way"
// resolves in the member's favour.
//
// ── DECISION: the member is told, and not in the admin console's words ───────
// A silently missing button reads as a bug and produces the email to
// abcac@abcac.org that this portal exists to avoid. So the row says why, in one
// plain sentence — but NOT the staff sentence. `adminInvoiceReceiptRefusal`
// names the payment provider and instructs the reader to go and look the charge
// up, which is staff work and provider detail a member must never be handed.
// The member's sentence names no provider, no table, no column and no
// identifier; it says what we cannot do, that they are not being asked for
// money, and who will fix it.
//
// The refusal also runs through `logAndMask`, so the real reason lands in the
// server log for staff while the member reads only the plain sentence — the
// same convention every other member-facing failure on this page follows.

import { isFabricatedPayment, type InvoiceFigureRow, type PaymentFigureRow } from "@/lib/figures";
import { logAndMask } from "@/lib/member-safe-error";

/** An `invoices` row, typed or `select("*")`-shaped. */
export type MemberInvoiceRowLike = InvoiceFigureRow | Record<string, unknown>;

/**
 * The one sentence a member reads in place of a receipt.
 *
 * Member-facing copy, so: no provider name, no identifier, no column name, no
 * database text, and no instruction that could be read as "pay it again". It
 * states that the invoice is settled as far as they are concerned, that the
 * receipt specifically is what we cannot produce, and that ABCAC will resolve
 * it without them doing anything.
 *
 * THIS WORDING WANTS AN OWNER COPY REVIEW — see the module header.
 */
export const MEMBER_RECEIPT_UNAVAILABLE =
  "This invoice is marked paid, but our record of the payment is incomplete, so we cannot " +
  "produce a receipt for it yet. You do not owe anything and you do not need to pay it again — " +
  "please contact ABCAC and we will confirm the payment and send you a receipt.";

/**
 * True when provenance alone bars a receipt for this invoice, with no logging
 * and no copy. The pure half of the rule, so a caller that only needs the
 * verdict (a test, a count, a future export) does not emit a log line.
 */
export function memberInvoiceReceiptRefused(invoice: MemberInvoiceRowLike): boolean {
  return isFabricatedPayment(invoice as PaymentFigureRow);
}

/**
 * The sentence to print instead of the receipt control, or `null` when the
 * receipt may be offered.
 *
 * Logs the real reason under `account/invoices:receipt-provenance` on the way
 * past, because a member reaching this state is something staff have to act on
 * and the member's sentence deliberately does not carry enough to act on. Only
 * the invoice's own id goes into the log line: no member name, email, amount or
 * identifier value.
 */
export function memberInvoiceReceiptRefusal(invoice: MemberInvoiceRowLike): string | null {
  if (!memberInvoiceReceiptRefused(invoice)) return null;
  const id = (invoice as { id?: unknown }).id;
  return logAndMask(
    "account/invoices:receipt-provenance",
    `invoice ${typeof id === "string" && id ? id : "(no id)"} is marked paid but carries a ` +
      "reference no payment provider could have issued; receipt withheld from the member",
    MEMBER_RECEIPT_UNAVAILABLE,
  );
}
