import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checkoutErrorMessage, isSettledCheckoutError } from "../src/lib/checkout-error-copy";
import { MemberMessageError } from "../src/lib/member-message-error";

const FORM = "src/app/(portal)/account/testing/testing-registration-form.tsx";
const ROUTE = "src/app/api/stripe/checkout/route.ts";

const source = (path: string) => readFileSync(path, "utf8");

/** Strip comments so prose about a pattern never satisfies a test about code. */
function code(path: string): string {
  return source(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** Every machine code the Checkout route can answer with, read from the route. */
function routeErrorCodes(): string[] {
  const text = source(ROUTE);
  const found = new Set<string>();
  for (const match of text.matchAll(/error:\s*"([a-z_]+)"/g)) found.add(match[1]);
  return [...found].sort();
}

describe("the exam registration form never shows a member a machine code", () => {
  it("reads a non-trivial set of codes off the route, so the sweep below is not vacuous", () => {
    const codes = routeErrorCodes();
    expect(codes.length).toBeGreaterThan(15);
    // The two a member reaches by paying and coming back.
    expect(codes).toContain("already_paid");
    expect(codes).toContain("testing_request_not_payable");
  });

  it("translates every one of them into a sentence that does not contain the code", () => {
    for (const codeName of routeErrorCodes()) {
      const message = checkoutErrorMessage(codeName, {
        alreadyPaid: "This exam registration has already been paid. Open Exam Registration to see its status.",
        fallback: "Your request was saved, but payment could not start. Open Exam Registration from your portal to try again.",
      });
      expect(message, `code ${codeName} leaked into its own member copy`).not.toContain(codeName);
      // No snake_case token at all: that shape is how a code reads on screen.
      expect(message, `code ${codeName} produced snake_case copy`).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
      expect(message.length, `code ${codeName} produced no copy`).toBeGreaterThan(20);
    }
  });

  it("never invites a retry for a record the guard refused as already settled", () => {
    for (const codeName of routeErrorCodes().filter(isSettledCheckoutError)) {
      const message = checkoutErrorMessage(codeName, {
        alreadyPaid: "This exam registration has already been paid. Open Exam Registration to see its status.",
      });
      expect(message, `${codeName} told the member to try again`).not.toMatch(/try again|resume/i);
    }
  });

  it("stopped throwing the route's answer as an Error, which is how the code reached the screen", () => {
    const text = code(FORM);
    expect(text).not.toContain('throw new Error(checkout.error');
    expect(text).not.toContain('"checkout_failed"');
    expect(text).toContain("checkoutErrorMessage(checkout.error");
    expect(text).toContain("isSettledCheckoutError(checkout.error)");
  });

  it("appends the resume hint only when resuming can work", () => {
    const text = code(FORM);
    expect(text).toMatch(/settled\s*\?\s*""\s*:\s*" Your request was saved; you can resume from Exam Registration\."/);
  });
});

describe("the exam registration form never shows a member provider text", () => {
  it("masks anything it did not write itself, and logs the real detail instead", () => {
    const text = code(FORM);
    expect(text).toContain("checkoutError instanceof MemberMessageError");
    expect(text).toContain('logAndMask(\n              "account/testing:registration_upload"');
    // The old line rendered whatever landed in the catch.
    expect(text).not.toContain("checkoutError instanceof Error ?");
  });

  it("still lets the Storage error throw raw, so the catch is what masks it", () => {
    const text = code(FORM);
    // Matching src/components/portal-forms.tsx: raw throws fall through and are
    // masked once, rather than each upload site inventing its own sentence.
    expect(text).toContain("if (letterError) throw letterError");
    expect(text).toContain("if (uploadError) throw uploadError");
  });

  it("marks the sentences it does own, so masking cannot swallow them", () => {
    const text = code(FORM);
    for (const owned of [
      "Upload no more than 10 supporting files.",
      "Each supporting file must be under 10MB.",
      "Your session expired. Sign in and resume payment from Exam Registration.",
    ]) {
      expect(text, `"${owned}" is no longer marked member-safe`).toContain(
        `throw new MemberMessageError("${owned}")`,
      );
    }
    expect(text).not.toContain('throw new Error("Upload no more than 10');
  });

  it("MemberMessageError keeps its message and is distinguishable from a plain Error", () => {
    const mine = new MemberMessageError("Each supporting file must be under 10MB.");
    expect(mine).toBeInstanceOf(Error);
    expect(mine.message).toBe("Each supporting file must be under 10MB.");
    expect(mine instanceof MemberMessageError).toBe(true);
    expect(new Error("new row for relation \"documents\" violates check constraint") instanceof MemberMessageError).toBe(false);
  });
});

describe("the other three pay surfaces already did this, and still do", () => {
  it("all four now route the route's code through the one shared helper", () => {
    for (const path of [
      FORM,
      "src/app/(portal)/account/testing/checkout/testing-checkout-button.tsx",
      "src/components/pay-invoice-button.tsx",
      "src/components/account/reciprocity-pay-button.tsx",
    ]) {
      expect(code(path), `${path} does not use the shared checkout copy`).toContain("checkoutErrorMessage(");
    }
  });
});
