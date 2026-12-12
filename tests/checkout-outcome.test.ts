import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHECKOUT_OUTCOME_COPY,
  checkoutOutcome,
  showsNextSteps,
  type CheckoutOutcome,
} from "@/lib/checkout-outcome";

// ---------------------------------------------------------------------------
// What /checkout/success is allowed to tell the member.
//
// The page said "Payment confirmed … A receipt has been emailed to you" from
// the mere fact that it had rendered. Three sessions reach it where that is
// false:
//
//   * payment_status "unpaid" + status "complete" — a delayed payment method
//     (ACH / bank debit). The session completes BEFORE the money clears and
//     /api/stripe/webhook deliberately skips it, so nothing is marked paid and
//     no receipt is sent.
//   * status "expired" — a 24h-unpaid session whose success URL the member
//     still had open. No charge was ever made.
//   * no session, or a retrieve that threw — nothing is known either way.
//
// These tests pin the decision, and pin that only the "paid" outcome is
// allowed to use the word.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");
const ALL: CheckoutOutcome[] = ["paid", "processing", "incomplete", "unknown"];

describe("checkoutOutcome", () => {
  it("reads a settled card payment as paid", () => {
    expect(checkoutOutcome({ payment_status: "paid", status: "complete" })).toBe("paid");
  });

  it("treats a zero-amount session as paid — there was nothing to collect", () => {
    expect(checkoutOutcome({ payment_status: "no_payment_required", status: "complete" })).toBe("paid");
  });

  it("reads a completed-but-uncleared session as processing (ACH / bank debit)", () => {
    expect(checkoutOutcome({ payment_status: "unpaid", status: "complete" })).toBe("processing");
  });

  it("reads an expired session as incomplete, however it is labelled", () => {
    expect(checkoutOutcome({ payment_status: "unpaid", status: "expired" })).toBe("incomplete");
    expect(checkoutOutcome({ payment_status: null, status: "expired" })).toBe("incomplete");
  });

  it("reads an open (unfinished) session as incomplete", () => {
    expect(checkoutOutcome({ payment_status: "unpaid", status: "open" })).toBe("incomplete");
  });

  it("is 'unknown', never 'paid', when there is no session to read", () => {
    // This is the case the old page answered with the paid confirmation.
    expect(checkoutOutcome(null)).toBe("unknown");
    expect(checkoutOutcome(undefined)).toBe("unknown");
    expect(checkoutOutcome({})).toBe("unknown");
  });

  it("ignores case and padding on both Stripe fields", () => {
    expect(checkoutOutcome({ payment_status: " PAID ", status: "complete" })).toBe("paid");
    expect(checkoutOutcome({ payment_status: "UNPAID", status: " Complete" })).toBe("processing");
  });
});

describe("CHECKOUT_OUTCOME_COPY", () => {
  it("claims the money arrived only on the paid outcome", () => {
    for (const outcome of ALL) {
      const copy = CHECKOUT_OUTCOME_COPY[outcome];
      const said = `${copy.title} ${copy.lead("Exam Registration")}`.toLowerCase();
      if (outcome === "paid") {
        expect(said).toContain("payment confirmed");
      } else {
        expect(said).not.toContain("payment confirmed");
      }
    }
  });

  it("never claims a receipt has already been sent", () => {
    // The receipt is sent by the webhook, which lands AFTER this redirect, so
    // the past tense was a claim about something that had not happened.
    for (const outcome of ALL) {
      const said = CHECKOUT_OUTCOME_COPY[outcome].lead("Exam Registration").toLowerCase();
      expect(said).not.toContain("has been emailed");
    }
  });

  it("says plainly that no charge was made when the checkout did not complete", () => {
    expect(CHECKOUT_OUTCOME_COPY.incomplete.lead(null).toLowerCase()).toContain("no charge was made");
  });

  it("names the product in the paid and processing leads when there is one", () => {
    expect(CHECKOUT_OUTCOME_COPY.paid.lead("Exam Registration")).toContain("Exam Registration");
    expect(CHECKOUT_OUTCOME_COPY.processing.lead("Exam Registration")).toContain("Exam Registration");
    // …and reads correctly without one.
    expect(CHECKOUT_OUTCOME_COPY.paid.lead(null)).not.toContain("undefined");
    expect(CHECKOUT_OUTCOME_COPY.paid.lead(null)).not.toContain("null");
  });
});

describe("showsNextSteps", () => {
  it("shows the workflow steps only when money is in hand or on its way", () => {
    expect(showsNextSteps("paid")).toBe(true);
    expect(showsNextSteps("processing")).toBe(true);
    // "ABCAC staff will review your exam registration" is false for a checkout
    // that never charged anything.
    expect(showsNextSteps("incomplete")).toBe(false);
    expect(showsNextSteps("unknown")).toBe(false);
  });
});

describe("the success page decides from the session", () => {
  const page = readFileSync(path.join(ROOT, "src/app/(site)/checkout/success/page.tsx"), "utf8");

  it("asks checkoutOutcome rather than assuming", () => {
    expect(page).toContain("checkoutOutcome(session)");
    expect(page).toContain("CHECKOUT_OUTCOME_COPY");
  });

  it("hard-codes neither the confirmation nor the receipt claim", () => {
    expect(page).not.toContain("Payment confirmed<");
    expect(page).not.toContain("A receipt has been emailed");
  });

  it("starts from 'unknown', so a failed retrieve cannot read as paid", () => {
    expect(page).toMatch(/let outcome: CheckoutOutcome = "unknown"/);
  });

  it("is pinned dynamic, so it is never served as a prerendered page", () => {
    // It was only dynamic by accident: the searchParams read sits behind
    // `isStripeConfigured`, so a build WITHOUT STRIPE_SECRET_KEY never touches
    // the query string and Next prerenders /checkout/success as static
    // content — one cached page for every payer. Confirmed against a real
    // `next build` of this tree with no Stripe key.
    expect(page).toMatch(/export const dynamic = "force-dynamic"/);
  });
});
