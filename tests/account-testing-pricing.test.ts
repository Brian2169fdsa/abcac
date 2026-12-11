import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getProductBySlug } from "@/lib/catalog";
import { TESTING_PRODUCT_BY_MODE } from "@/lib/testing-requests";
import { formatFee, testingFees, testingTotalCents } from "@/app/(portal)/account/testing/pricing";

const CERT_ONLY = "certification-certification-only-fee-already-passed-icrc-exam";
const cents = (slug: string) => Math.round(getProductBySlug(slug)!.price * 100);

describe("exam registration prices come from the product catalog", () => {
  it("quotes the catalog price of the products the checkout route charges", () => {
    const fees = testingFees();
    expect(fees.inPersonCents).toBe(cents(TESTING_PRODUCT_BY_MODE.in_person));
    expect(fees.remoteCents).toBe(cents(TESTING_PRODUCT_BY_MODE.remote));
    expect(fees.credentialAddOnCents).toBe(cents(CERT_ONLY));
  });

  it("totals a saved request exactly as checkout does (exam + certification fee when requested)", () => {
    expect(testingTotalCents({ testing_mode: "in_person", seeks_abcac_credential: false })).toBe(cents(TESTING_PRODUCT_BY_MODE.in_person));
    expect(testingTotalCents({ testing_mode: "remote", seeks_abcac_credential: false })).toBe(cents(TESTING_PRODUCT_BY_MODE.remote));
    expect(testingTotalCents({ testing_mode: "remote", seeks_abcac_credential: true })).toBe(cents(TESTING_PRODUCT_BY_MODE.remote) + cents(CERT_ONLY));
    expect(testingTotalCents({ testing_mode: "in_person", seeks_abcac_credential: true })).toBe(cents(TESTING_PRODUCT_BY_MODE.in_person) + cents(CERT_ONLY));
  });

  it("returns null for a request it cannot price instead of guessing", () => {
    expect(testingTotalCents({ testing_mode: "by_mail" })).toBeNull();
    expect(testingTotalCents({ testing_mode: null })).toBeNull();
  });
});

describe("formatFee", () => {
  it("prints whole dollars without cents and keeps real cents", () => {
    expect(formatFee(22500)).toBe("$225");
    expect(formatFee(22550)).toBe("$225.50");
    expect(formatFee(123400)).toBe("$1,234");
  });
  it("returns null for unknown amounts", () => {
    expect(formatFee(null)).toBeNull();
    expect(formatFee(undefined)).toBeNull();
    expect(formatFee(0)).toBeNull();
    expect(formatFee(Number.NaN)).toBeNull();
  });
});

// Guard against a price being typed back into the exam pages.
describe("exam pages carry no hard-coded dollar amounts", () => {
  const dir = path.resolve(__dirname, "../src/app/(portal)/account/testing");
  for (const file of ["page.tsx", "testing-registration-form.tsx", "checkout/page.tsx", "checkout/testing-checkout-button.tsx"]) {
    it(file, () => {
      const source = readFileSync(path.join(dir, file), "utf8");
      // "$225", "$ 275.00" … but not template expressions like `${total}`.
      expect(source.match(/\$\s?\d/g)).toBeNull();
      // The old inline arithmetic: (remote ? 275 : 225) + (credential ? 150 : 0).
      expect(source).not.toMatch(/\b(225|275|150)\b/);
    });
  }
});
