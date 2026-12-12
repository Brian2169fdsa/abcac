import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkoutErrorMessage, isSettledCheckoutError } from "@/lib/checkout-error-copy";

// ---------------------------------------------------------------------------
// What a member is told when a payment will not start.
//
// Both Checkout routes answer failures with a machine code. Three rules:
//   • the code itself is never shown,
//   • "already paid" / "not payable" never invite a retry — a retry there is an
//     attempt at a second charge, which is exactly what the route refused,
//   • "payments are off" is distinguishable from "something went wrong", because
//     the member's next step differs (pay by check vs. try again).
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");
const ROUTES = [
  "src/app/api/stripe/checkout/route.ts",
  "src/app/api/stripe/invoice-checkout/route.ts",
];

describe("checkoutErrorMessage", () => {
  it("never echoes the machine code back at the member", () => {
    const codes = [
      "payments_paused",
      "payments_not_configured",
      "price_not_found",
      "certification_price_not_found",
      "already_paid",
      "invoice_not_payable",
      "testing_request_not_payable",
      "application_not_payable",
      "unauthorized",
      "authentication_required",
      "forbidden",
      "invoice_not_found",
      "application_not_found",
      "payment_profile_incomplete",
      "checkout_in_progress",
      "checkout_failed",
      "payment_form_save_failed",
      "invalid_json",
    ];
    for (const code of codes) {
      const message = checkoutErrorMessage(code);
      expect(message, code).not.toContain("_");
      expect(message, code).not.toContain(code);
      expect(message.length, code).toBeGreaterThan(10);
    }
  });

  it("tells a member whose payment is settled to look at the status, not to retry", () => {
    for (const code of [
      "already_paid",
      "invoice_not_payable",
      "testing_request_not_payable",
      "application_not_payable",
    ]) {
      expect(isSettledCheckoutError(code), code).toBe(true);
      expect(checkoutErrorMessage(code), code).not.toMatch(/try again/i);
    }
  });

  it("lets the caller name the record in the settled message", () => {
    expect(
      checkoutErrorMessage("already_paid", { alreadyPaid: "This exam seat is already paid." }),
    ).toBe("This exam seat is already paid.");
  });

  it("distinguishes payments being off from a transient failure", () => {
    const off = checkoutErrorMessage("payments_paused");
    expect(off).toBe(checkoutErrorMessage("payments_not_configured"));
    expect(off).toMatch(/check or money order/i);
    expect(off).not.toMatch(/try again/i);
    expect(checkoutErrorMessage("checkout_failed")).toMatch(/try again/i);
  });

  it("falls back for an unknown, absent or non-string code", () => {
    const fallback = checkoutErrorMessage("checkout_failed");
    expect(checkoutErrorMessage(undefined)).toBe(fallback);
    expect(checkoutErrorMessage(null)).toBe(fallback);
    expect(checkoutErrorMessage(42)).toBe(fallback);
    expect(checkoutErrorMessage("something_new_next_year")).toBe(fallback);
    expect(checkoutErrorMessage("whatever", { fallback: "Custom." })).toBe("Custom.");
    expect(isSettledCheckoutError(undefined)).toBe(false);
  });

  it("covers every code the two Checkout routes can actually return", () => {
    // A code the routes return but this map has never heard of still reaches a
    // sentence (the fallback), so this is a completeness check, not a guard
    // against a crash: it fails when a route grows a code whose member-facing
    // wording someone should decide on.
    const decided = new Set([
      // Payment is not available right now.
      "payments_paused",
      "payments_not_configured",
      "price_not_found",
      "certification_price_not_found",
      // Settled or closed — never invite a retry.
      "already_paid",
      "invoice_not_payable",
      "testing_request_not_payable",
      "application_not_payable",
      // Sign in again.
      "unauthorized",
      "authentication_required",
      // Not on this member's account.
      "forbidden",
      "invoice_not_found",
      "testing_request_not_found",
      "reciprocity_request_not_found",
      "application_not_found",
      "sync_request_not_found",
      "product_not_found",
      // The member has to add something to their profile first.
      "payment_profile_incomplete",
      // One payable session per record (migration 075). Reached only when two
      // requests race for the same record, so "try again in a moment" is both
      // true and useful — unlike a settled error, a retry here works.
      "checkout_in_progress",
      // Deliberately generic — the member's next step is the same for all of
      // these: try again, then contact ABCAC. They are bad requests or server
      // faults the member cannot act on.
      "invalid_json",
      "missing invoice_id",
      "missing_slug",
      "checkout_failed",
      "payment_form_save_failed",
      "payment_form_required",
      "workflow_required",
      "certification_required",
      "application_required",
      "application_type_mismatch",
      "invalid_testing_mode",
      "invalid_sync_product",
    ]);
    const found = new Set<string>();
    for (const route of ROUTES) {
      const src = readFileSync(path.join(ROOT, route), "utf8");
      for (const match of src.matchAll(/error:\s*"([^"]+)"/g)) found.add(match[1]);
    }
    expect(found.size).toBeGreaterThan(5);
    const undecided = [...found].filter((code) => !decided.has(code));
    expect(undecided).toEqual([]);
  });
});
