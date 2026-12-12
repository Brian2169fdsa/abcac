/**
 * Member-facing copy for the error codes the two Checkout routes return.
 *
 * `/api/stripe/checkout` and `/api/stripe/invoice-checkout` answer a failed
 * attempt with a short machine code (`payments_paused`, `already_paid`,
 * `invoice_not_payable`, …). Those codes are for the client, not the member:
 * a member must never be shown one, and must never be told to "try again"
 * when trying again cannot work — "already paid" and "not payable" are the
 * two codes a member reaches by paying and then coming back, and inviting a
 * retry there invites a second charge the guard just refused.
 *
 * Kept as one pure function so the three pay buttons (invoice, exam seat,
 * reciprocity fee) cannot drift apart on what the same code means, and so the
 * mapping is testable without a browser. The caller supplies the copy that is
 * specific to its flow; everything shared lives here.
 *
 * This is the client-side counterpart to `logAndMask` in
 * `src/lib/member-safe-error.ts`: that one masks server errors, this one
 * translates the codes those masked answers carry.
 */

export interface CheckoutErrorCopyOptions {
  /**
   * What to say when the record is already paid, or is closed and cannot be
   * paid. Should point the member at where to see the current status rather
   * than at the button they just pressed.
   */
  alreadyPaid?: string;
  /** What to say for anything unrecognised. */
  fallback?: string;
}

const PAYMENTS_UNAVAILABLE =
  "Online payment is not open yet. Please contact ABCAC to pay by check or money order.";

const DEFAULT_ALREADY_PAID = "This has already been paid. Refresh the page to see its status.";

const DEFAULT_FALLBACK = "Payment could not start. Please try again, or contact ABCAC.";

/**
 * `workflow_required` means the product has a dedicated portal form
 * (certification sync, reciprocity transfer, exam pre-registration) and the
 * member pressed Pay without one. The route returns the portal path alongside
 * the code; the caller renders that as a link, so the sentence here stays
 * path-free and testable.
 */
const WORKFLOW_REQUIRED =
  "This item is not paid for from this page. It is part of a form in your member portal, and payment is the last step of that form.";

/**
 * True for codes where pressing the button again cannot help, because the
 * record is settled or closed. Callers use this to suppress a retry hint.
 */
export function isSettledCheckoutError(code: unknown): boolean {
  return (
    code === "already_paid" ||
    code === "invoice_not_payable" ||
    code === "testing_request_not_payable" ||
    code === "application_not_payable"
  );
}

/** Translates a Checkout route error code into one plain member-safe sentence. */
export function checkoutErrorMessage(
  code: unknown,
  options: CheckoutErrorCopyOptions = {},
): string {
  if (isSettledCheckoutError(code)) {
    return options.alreadyPaid ?? DEFAULT_ALREADY_PAID;
  }
  switch (code) {
    case "payments_paused":
    case "payments_not_configured":
    // An unseeded Stripe price is ABCAC's to fix, not the member's: from the
    // member's side it is indistinguishable from payments being closed.
    case "price_not_found":
    case "certification_price_not_found":
      return PAYMENTS_UNAVAILABLE;
    case "unauthorized":
    case "authentication_required":
      return "Please sign in again and retry the payment.";
    case "forbidden":
    case "invoice_not_found":
    case "testing_request_not_found":
    case "reciprocity_request_not_found":
    case "application_not_found":
    case "sync_request_not_found":
    case "product_not_found":
      return "We could not find that item on your account. Please contact ABCAC.";
    case "payment_profile_incomplete":
      return "Add an email address to your profile before paying, then try again.";
    // One payable Checkout session per record (migration 075). Almost always
    // the member is simply sent back to the session they already have open —
    // this code is only reached in the instant TWO requests race for the same
    // record and the winner has not got a Stripe URL yet, so "try again" is
    // genuinely the right advice and it works within seconds.
    case "checkout_in_progress":
      return "A payment for this is already being opened. Give it a moment and try again.";
    // The payer form on the public product page. Both of these name the form,
    // because the member's next action is in it.
    case "payment_form_required":
      return "Please complete the payment details form before continuing.";
    case "payment_form_save_failed":
      return "We could not securely save your payment details. Please try again, or contact ABCAC.";
    // The printed certificate copy is a copy of a credential the member must
    // already hold.
    case "certification_required":
      return "This item is only available once you hold an ABCAC certification. Please contact ABCAC if you believe that is wrong.";
    // These three are NOT "nothing the member can do". Each names a step taken
    // somewhere else in the portal, and the generic "try again" leaves the
    // member pressing a button that cannot ever work.
    case "workflow_required":
      return WORKFLOW_REQUIRED;
    case "application_required":
      return "This fee is paid as part of an application. Start the application in your member portal first — payment is the last step of that form.";
    case "application_type_mismatch":
      return "This fee does not match the application it was opened from. Open that application in your member portal and pay from there.";
    default:
      return options.fallback ?? DEFAULT_FALLBACK;
  }
}
