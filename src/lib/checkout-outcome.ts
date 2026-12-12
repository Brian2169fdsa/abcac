// ABCAC — what actually happened at Stripe Checkout, as the member is told it.
//
// /checkout/success is the page Stripe sends the member to, and it used to say
// one thing only: "Payment confirmed … A receipt has been emailed to you."
// It said it from the presence of the page, never from the session, so it said
// it in three cases where it was not true:
//
//   • A DELAYED payment method (ACH / bank debit). Stripe completes the
//     Checkout Session before the money clears and follows up hours or days
//     later with checkout.session.async_payment_succeeded or _failed. The
//     session comes back `payment_status: "unpaid"`, and the webhook
//     deliberately skips it ("checkout session completed but unpaid — waiting
//     for async payment"), so nothing is marked paid, no receipt is sent, and
//     the member had just been told both had happened.
//   • An EXPIRED session (24h unpaid) whose success URL the member still has
//     open or bookmarked. No charge was ever made.
//   • An OPEN session — the success URL reached without finishing checkout.
//
// The receipt is a separate honesty problem even on the happy path: the receipt
// email is sent by the webhook, which arrives moments AFTER the redirect, so
// "has been emailed" is a claim about something that has not happened yet.
// `COPY` therefore says it is on its way.
//
// Pure so the decision is unit-testable with no Stripe and no page render
// (tests/checkout-outcome.test.ts); the success page renders what it returns.

/** The four things a member's arrival on /checkout/success can mean. */
export type CheckoutOutcome =
  /** The money is at Stripe. The only case that may say "paid". */
  | "paid"
  /** Checkout finished but the payment has not cleared (ACH / bank debit). */
  | "processing"
  /** No charge was made: the session expired, or was never completed. */
  | "incomplete"
  /** No session id, or Stripe could not be asked. Claim nothing either way. */
  | "unknown";

/** The fields of a Stripe Checkout Session this decision reads. */
export interface CheckoutSessionOutcomeFields {
  /** "paid" | "unpaid" | "no_payment_required" */
  payment_status?: string | null;
  /** "open" | "complete" | "expired" */
  status?: string | null;
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

/**
 * What to tell the member, from the session Stripe just redirected them out of.
 *
 * `null`/`undefined` (no session id on the URL, or the retrieve failed) is
 * "unknown", not "paid": the generic confirmation this page fell back to was
 * itself the claim that the money had arrived.
 *
 * `payment_status` decides first, because it is the one field that speaks about
 * the money. "no_payment_required" is a zero-amount session (a 100% coupon, a
 * $0 line item) — nothing to collect, so the thing the member paid for is
 * settled and counts as "paid".
 */
export function checkoutOutcome(
  session: CheckoutSessionOutcomeFields | null | undefined,
): CheckoutOutcome {
  if (!session) return "unknown";
  const paymentStatus = text(session.payment_status);
  if (paymentStatus === "paid" || paymentStatus === "no_payment_required") return "paid";

  const status = text(session.status);
  if (status === "expired") return "incomplete";
  // Checkout finished with the money not yet collected: a delayed payment
  // method is clearing. Stripe will send async_payment_succeeded / _failed.
  if (paymentStatus === "unpaid" && status === "complete") return "processing";
  if (paymentStatus === "unpaid") return "incomplete";
  return "unknown";
}

/** Member-facing heading + lead paragraph for each outcome. */
export const CHECKOUT_OUTCOME_COPY: Record<
  CheckoutOutcome,
  { title: string; lead: (productName: string | null) => string; tone: "success" | "pending" | "stopped" }
> = {
  paid: {
    title: "Payment confirmed",
    lead: (productName) =>
      `Thank you${productName ? ` for your ${productName} payment` : ""}. A receipt is on its way to your email.`,
    tone: "success",
  },
  processing: {
    title: "Payment is processing",
    lead: (productName) =>
      `Thank you. Your bank is still clearing${productName ? ` the ${productName} payment` : " this payment"}, which can take a few business days. Nothing more is needed from you — we will email your receipt and update your member account as soon as it settles.`,
    tone: "pending",
  },
  incomplete: {
    title: "This payment was not completed",
    lead: () =>
      "No charge was made — the checkout was closed or it expired before payment. Your form or request is saved, so you can start payment again from your member account whenever you are ready.",
    tone: "stopped",
  },
  unknown: {
    title: "Thank you",
    lead: () =>
      "We could not confirm the status of this checkout just now. Open Invoices & Receipts in your member account to see whether the payment was recorded, and contact ABCAC if it is not there shortly.",
    tone: "pending",
  },
};

/** True when the "what happens next" steps for the paid record should be shown. */
export function showsNextSteps(outcome: CheckoutOutcome): boolean {
  return outcome === "paid" || outcome === "processing";
}
