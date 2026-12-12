import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  applicationFeeNotification,
  examPaymentNotification,
  recordReference,
} from "@/lib/payment-notifications";

// ---------------------------------------------------------------------------
// The two member notices a settled payment owes.
//
// The Stripe webhook used to write both with a bare `notifications.insert`, so
// one session delivered twice (checkout.session.completed followed by
// async_payment_succeeded, or a redelivery after a run that failed after
// writing `payments`) told the member the same thing twice. They now go
// through `ensureNotification`, which de-duplicates on member + TITLE inside a
// five-minute window.
//
// That makes the title the de-duplication key, and these tests pin both halves
// of what it has to do: collapse a REPEAT of one payment, and never collapse
// two DIFFERENT ones. A constant title would have done the first and silently
// broken the second — a member who paid for two exam seats inside five minutes
// would have been told about one of them.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");
const SEAT_A = "aaaaaaaa-1111-4222-8333-444455556666";
const SEAT_B = "bbbbbbbb-1111-4222-8333-444455556666";

describe("recordReference", () => {
  it("is the first 8 characters of the record's id", () => {
    expect(recordReference(SEAT_A)).toBe("aaaaaaaa");
    expect(recordReference("7f3c21aa-1111-4222-8333-444455556666")).toBe("7f3c21aa");
  });

  it("lower-cases and drops anything a uuid does not contain", () => {
    expect(recordReference("7F3C-21AA-xx")).toBe("7f3c21aa");
  });

  it("is empty for a missing id, so a caller can refuse to build a title", () => {
    expect(recordReference(null)).toBe("");
    expect(recordReference(undefined)).toBe("");
    expect(recordReference("   ")).toBe("");
  });
});

describe("examPaymentNotification", () => {
  it("tells the member their seat is paid and points at the tracking page", () => {
    const row = examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A, examCode: "ADC" });
    expect(row).toMatchObject({ member_id: "m-1", category: "application", link: "/account/testing" });
    expect(row!.title).toContain("Exam registration payment received");
    expect(row!.body).toContain("SMT");
  });

  it("names the exam, so a member with two reads which is which", () => {
    expect(examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A, examCode: "ADC" })!.title)
      .toContain("ADC");
    // No exam code on the session is not a reason to produce a broken title.
    expect(examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A })!.title)
      .toBe("Exam registration payment received (ref aaaaaaaa)");
  });

  it("repeats the SAME title for the same seat — so a replay is de-duplicated", () => {
    const first = examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A, examCode: "ADC" });
    const again = examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A, examCode: "ADC" });
    expect(again!.title).toBe(first!.title);
  });

  it("gives two seats two titles — even two seats for the SAME exam", () => {
    const a = examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_A, examCode: "ADC" });
    const b = examPaymentNotification({ memberId: "m-1", testingRequestId: SEAT_B, examCode: "ADC" });
    expect(a!.title).not.toBe(b!.title);
  });

  it("refuses to build a notice with no member or no record to key it to", () => {
    expect(examPaymentNotification({ memberId: null, testingRequestId: SEAT_A })).toBeNull();
    expect(examPaymentNotification({ memberId: "m-1", testingRequestId: null })).toBeNull();
    expect(examPaymentNotification({ memberId: "  ", testingRequestId: SEAT_A })).toBeNull();
  });
});

describe("applicationFeeNotification", () => {
  it("tells the member the packet is in the review queue", () => {
    const row = applicationFeeNotification({ memberId: "m-1", applicationId: SEAT_A, productName: "Certification Renewal" });
    expect(row).toMatchObject({ member_id: "m-1", category: "application", link: "/account/applications" });
    expect(row!.title).toContain("Application fee received");
    expect(row!.body).toContain("Certification Renewal");
  });

  it("falls back to plain wording when the product name is missing", () => {
    expect(applicationFeeNotification({ memberId: "m-1", applicationId: SEAT_A })!.body)
      .toBe("ABCAC received your application fee. Your packet is now in the review queue.");
  });

  it("keys the title to the application, not to the fee product", () => {
    // Two fees of the SAME kind (two CEU workshop endorsements, say) must still
    // be two notices.
    const a = applicationFeeNotification({ memberId: "m-1", applicationId: SEAT_A, productName: "CEU Workshop" });
    const b = applicationFeeNotification({ memberId: "m-1", applicationId: SEAT_B, productName: "CEU Workshop" });
    expect(a!.title).not.toBe(b!.title);
    expect(a!.title).toContain("aaaaaaaa");
  });

  it("refuses to build a notice with no member or no application", () => {
    expect(applicationFeeNotification({ memberId: null, applicationId: SEAT_A })).toBeNull();
    expect(applicationFeeNotification({ memberId: "m-1", applicationId: "" })).toBeNull();
  });
});

describe("the paid-checkout path writes both notices through ensureNotification", () => {
  // A bare insert is the bug these builders exist for. If one comes back, the
  // member starts receiving duplicates again and nothing else would catch it.
  //
  // The two notices moved out of the webhook route and into
  // src/lib/checkout-settle.ts, which is the one place a settled payment's
  // record transitions are applied — the webhook and the reconciliation sweep
  // both call it, so a second copy of this rule could not drift into existence
  // without this test seeing it.
  const SOURCES = [
    "src/app/api/stripe/webhook/route.ts",
    "src/lib/checkout-settle.ts",
    "src/lib/checkout-reconcile.ts",
  ].map((relative) => readFileSync(path.join(ROOT, relative), "utf8"));
  const settle = SOURCES[1];

  it("never inserts into notifications directly, anywhere on the path", () => {
    for (const source of SOURCES) {
      expect(source).not.toMatch(/from\("notifications"\)\s*\.insert/);
      expect(source).not.toMatch(/from\('notifications'\)\s*\.insert/);
    }
  });

  it("builds each notice from this module", () => {
    expect(settle).toContain("examPaymentNotification(");
    expect(settle).toContain("applicationFeeNotification(");
    expect(settle).toContain("ensureNotification(");
  });
});
