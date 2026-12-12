// ABCAC — WHAT STAFF ARE SHOWN for a `payments` row, one rule, one place.
//
// This is the admin counterpart of src/lib/member-payment-visibility.ts. Read
// that file for the member half; the two rules are deliberately different and
// the difference is the whole point of this module.
//
// ── The defect ───────────────────────────────────────────────────────────────
// `public.payments` is not a clean ledger. It holds 183 real Stripe charges
// (~$37,082) AND 63 fabricated seeded rows (~$8,825) whose ids look like
// `cs_demo_…`, about 60 of them orphaned with no `member_id`. The owner has
// decided the fabrications STAY in the table, so every consumer must filter
// itself.
//
// The reporting arithmetic learned that in #200 (src/lib/figures.ts), the
// automation engine in #203 and the member's own screens in #205. The ADMIN
// console was left half-taught, in two separate ways:
//
//   1. Its queries did not carry the columns the rule reads. `paymentProvenance`
//      looks at four id columns and a column ABSENT from a PostgREST row object
//      is indistinguishable from a column that is NULL — so a row from a
//      `select()` naming only `stripe_session_id` classifies "unidentified" and
//      silently drops out of a real-money filter. Four of the six admin readers
//      selected one id column, or two. A genuine charge identified only by
//      `stripe_charge_id` was therefore missing from what staff were shown,
//      which is the failure direction nobody notices: a total that is merely
//      smaller.
//   2. Where it did filter, it filtered SILENTLY. The Finance list dropped the
//      fabricated rows out of the table altogether, so the staff who are
//      supposed to get them deleted could not see them.
//
// ── THE RULE ─────────────────────────────────────────────────────────────────
// Staff see EVERY `payments` row, including the fabricated ones — and no
// fabricated or unidentified row is ever inside a money total, a receipt or a
// refund.
//
//   SHOW, never hide. Staff are the people who clear these rows. The member's
//   rule is the opposite (a fabricated row is hidden from the member, because
//   nothing on their screen could act on it) and that asymmetry is intended.
//
//   LABEL, unmistakably. A row carrying money that was never collected must not
//   render as an ordinary line beside real charges, so every per-row admin list
//   prints `adminPaymentFlag()`'s label next to it.
//
//   EXCLUDE from every total, and SAY SO. `computeRevenue` already holds the
//   excluded count and amount under `excludedFabricated*` / `excludedUnidentified*`.
//   An admin surface renders `adminExclusionNote()` beside its total rather than
//   letting the money disappear. This is also what keeps the admin and the
//   member honest about each other: /account/invoices shows an unidentified row
//   as a line while leaving it out of "Total paid", and the admin mirror of the
//   same member now states the same exclusion in words, so two screens showing
//   two numbers for one member always say why.
//
//   REFUSE to assert money moved. A receipt is a document saying a payment
//   happened; a refund sends money to a payer. Neither may be produced for a
//   row Stripe cannot account for — `adminReceiptRefusal()` and
//   `adminRefundRefusal()` are the two refusals, and both fire BEFORE any
//   Stripe call so staff read staff-facing copy instead of a raw API error.
//
// ── Why the columns and not the prefix ───────────────────────────────────────
// A filter demanding `cs_live_`/`cs_test_` would delete all 183 historical
// charges (scripts/import-stripe-history.ts writes `stripe_session_id` =
// `ch_…`) and every subscription renewal (the webhook's `invoice.paid` handler
// writes `in_…`). So the test is `paymentProvenance`, not a prefix, and the
// query must name all four of `STRIPE_ID_FIELDS`. Naming a column that does
// NOT exist is worse than omitting one: PostgREST answers 400 and that failure
// takes down the WHOLE select. All four exist on `public.payments` —
// `stripe_session_id` and `stripe_event_id` since migration 004,
// `stripe_payment_intent` and `stripe_charge_id` since 057, both applied.
//
// tests/admin-payment-provenance.test.ts pins all of it: that every admin
// `payments` select names the four columns, that those columns exist in
// supabase/migrations/, that each surface labels a fabricated row, that the
// totals exclude it, and that the receipt and the refund refuse it.

import {
  isFabricatedPayment,
  isUnidentifiedPayment,
  type InvoiceFigureRow,
  paymentProvenance,
  type PaymentFigureRow,
  type PaymentProvenance,
  type RevenueFigures,
} from "@/lib/figures";
import { formatCents } from "@/lib/format";

/**
 * What the admin callers actually hold. Two of the six type their rows and the
 * rest carry `select("*")`-shaped `Record<string, unknown>`; `paymentProvenance`
 * reads its four id columns off the row dynamically either way, so both shapes
 * are accepted here instead of forcing a cast at every call site.
 */
export type AdminPaymentRowLike = PaymentFigureRow | Record<string, unknown>;

const asRow = (row: AdminPaymentRowLike): PaymentFigureRow => row as PaymentFigureRow;

/** Provenance of a row, for a surface that wants to branch on it directly. */
export function adminPaymentProvenance(row: AdminPaymentRowLike): PaymentProvenance {
  return paymentProvenance(asRow(row));
}

/**
 * The short, unmistakable label a per-row admin list prints next to a row that
 * is not real money, and `null` for a row that is.
 *
 * `label` is the badge; `detail` is the one sentence that says what staff
 * should do about it. Deliberately blunt: "Seeded" on its own reads like a
 * status, and the row is sitting next to a dollar amount.
 */
export interface AdminPaymentFlag {
  provenance: Exclude<PaymentProvenance, "stripe">;
  label: string;
  detail: string;
}

const FABRICATED_FLAG: AdminPaymentFlag = {
  provenance: "fabricated",
  label: "NOT REAL MONEY — seeded row",
  detail:
    "This row carries an identifier Stripe could not have issued, so no money was collected. " +
    "It is excluded from every total, no receipt can be issued for it and it cannot be refunded. " +
    "Delete it once the owner confirms.",
};

const UNIDENTIFIED_FLAG: AdminPaymentFlag = {
  provenance: "unidentified",
  label: "NO STRIPE REFERENCE — unverified",
  detail:
    "This row carries no Stripe identifier in any of the four id columns, so nothing attributes " +
    "it to a charge. It is held out of every total until someone confirms whether the money is " +
    "real. The member is still shown it, so the two screens can disagree until it is resolved.",
};

/** The flag for a row, or `null` when Stripe can account for it. */
export function adminPaymentFlag(row: AdminPaymentRowLike): AdminPaymentFlag | null {
  if (isFabricatedPayment(asRow(row))) return FABRICATED_FLAG;
  if (isUnidentifiedPayment(asRow(row))) return UNIDENTIFIED_FLAG;
  return null;
}

/** The badge text alone, for a table cell. `"—"` keeps a column aligned. */
export function adminPaymentFlagLabel(row: AdminPaymentRowLike, fallback = "Stripe"): string {
  return adminPaymentFlag(row)?.label ?? fallback;
}

/**
 * The sentence an admin surface prints BESIDE a money total to say what the
 * total left out. `null` when nothing was excluded, so the surface renders
 * nothing rather than "excluded $0".
 *
 * Takes the `RevenueFigures` the surface already computed, so the words and the
 * number can never drift apart: both come from the same `computeRevenue` call.
 */
export function adminExclusionNote(revenue: RevenueFigures): string | null {
  const parts: string[] = [];
  if (revenue.excludedFabricatedCount > 0) {
    parts.push(
      `${formatCents(revenue.excludedFabricatedCents)} across ${revenue.excludedFabricatedCount} ` +
        `seeded row${revenue.excludedFabricatedCount === 1 ? "" : "s"} that is not real money`,
    );
  }
  if (revenue.excludedUnidentifiedCount > 0) {
    parts.push(
      `${formatCents(revenue.excludedUnidentifiedCents)} across ${revenue.excludedUnidentifiedCount} ` +
        `row${revenue.excludedUnidentifiedCount === 1 ? "" : "s"} with no Stripe reference`,
    );
  }
  if (parts.length === 0) return null;
  return `Excluded from this total: ${parts.join(", and ")}.`;
}

/**
 * Why a receipt may NOT be produced for this row, or `null` when it may.
 *
 * A receipt is a document asserting that money changed hands. For a fabricated
 * row that assertion is false, and a printed ABCAC receipt is exactly the kind
 * of artefact that outlives the conversation about where the row came from. The
 * member side reached the same place in #205 by filtering the row out of the
 * list the receipt button sits in; staff keep the row and lose the button.
 *
 * An "unidentified" row is NOT refused: there is no evidence either way, the
 * member is shown it, and a receipt for money someone really did pay is theirs
 * to have. It is labelled instead.
 */
export function adminReceiptRefusal(row: AdminPaymentRowLike): string | null {
  if (!isFabricatedPayment(asRow(row))) return null;
  return (
    "No receipt can be issued for this row. Its identifier is one Stripe could not have issued, " +
    "so no money was collected — a receipt would be a document asserting a payment that never " +
    "happened. If you believe this charge is real, find it in Stripe first."
  );
}

/**
 * The error code `issueRefund` returns for a row with no real Stripe object
 * behind it. Kept next to the rule so the server action and the panel's copy
 * cannot drift.
 */
export const REFUND_REFUSED_FABRICATED = "fabricated_payment";

/** Staff-facing copy for that code, rendered by the refund panel. */
export const REFUND_REFUSED_FABRICATED_TEXT =
  "This is a seeded row, not a real charge — there is nothing at Stripe to refund.";

/**
 * Why a refund may NOT be attempted for this row, or `null` when it may.
 *
 * Returns the error CODE, not prose, because the caller is a server action
 * whose contract is `{ ok: false, error: string }`. The point is that the
 * refusal happens before `stripe.refunds.create` is ever called: a seeded row
 * whose fake id happens to start `pi_` would otherwise be sent to Stripe and
 * come back as a raw API message in a staff member's face.
 *
 * Real rows are untouched. This adds one refusal and changes no other branch.
 */
export function adminRefundRefusal(row: AdminPaymentRowLike): string | null {
  return isFabricatedPayment(asRow(row)) ? REFUND_REFUSED_FABRICATED : null;
}

// ── The same refusal, for an `invoices` row ──────────────────────────────────
//
// `/admin/invoices` is the one admin surface that actually RENDERS a receipt
// control (`ReceiptDownload`). The payment detail page carries the refusal
// without a control and says so in a comment: "if one is ever added it must
// consult `adminReceiptRefusal`". The Invoices page had the control and
// consulted nothing — its only gate was `status === "paid"` — so a paid invoice
// carrying a reference Stripe could not have issued offered staff a printable,
// branded ABCAC receipt for money nobody collected.
//
// WHY THIS IS THE SAME RULE AND NOT A NEW ONE. The question a receipt asks is
// "did Stripe account for this?", and that is `paymentProvenance` — read off
// whichever id columns the row carries. `invoices` carries two of the four:
// `stripe_payment_intent` (migration 001, live) and `stripe_session_id`
// (migration 068, NOT yet applied in production, so `select("*")` does not
// return it there yet). The absent columns simply contribute no evidence, which
// is why the rule is written to read what is present rather than to demand all
// four.
//
// WHY NOT `invoiceSettledThroughStripe`. That predicate (src/lib/figures.ts)
// answers a DIFFERENT question — "does this invoice also have a `payments` row,
// so adding it to revenue would double-count?" — and it is false for an invoice
// an admin marked paid by hand. Gating a receipt on it would refuse every
// office cheque: real money, correctly recorded, whose receipt the member is
// entitled to. That is the trap this helper exists to avoid.

/** An `invoices` row, typed or `select("*")`-shaped. */
export type AdminInvoiceRowLike = InvoiceFigureRow | Record<string, unknown>;

/**
 * Why a receipt may NOT be produced for this INVOICE, or `null` when it may.
 *
 * Only the fabricated case is refused, exactly as for a `payments` row:
 *
 *   • a real Stripe reference (`cs_live_`/`cs_test_`/`in_`/`pi_`/`ch_`/…) —
 *     allowed, the member paid through the portal;
 *   • NO reference at all — ALLOWED. For an invoice this is the ordinary
 *     hand-marked case (an office cheque, a payment taken off-platform), and
 *     `memberTotalPaidCents` already counts it as money received. Refusing it
 *     would take a receipt away from someone who really paid, which is the
 *     worse failure: the money is real and the member has nothing to show for
 *     it;
 *   • a reference Stripe could not have issued (`cs_demo_…` and any later
 *     flavour of fake — see the marker veto in src/lib/figures.ts) — REFUSED.
 *     That is positive evidence the row is seed data, not a payment.
 */
export function adminInvoiceReceiptRefusal(invoice: AdminInvoiceRowLike): string | null {
  if (!isFabricatedPayment(invoice as PaymentFigureRow)) return null;
  return (
    "No receipt can be issued for this invoice. Its Stripe reference is one Stripe could not " +
    "have issued, so no money was collected for it — a receipt would be a document asserting a " +
    "payment that never happened. If you believe this invoice was paid, find the payment in " +
    "Stripe first."
  );
}
