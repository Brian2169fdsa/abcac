import { describe, it, expect } from "vitest";
import {
  FEE_STATUS_META,
  RECORD_TABLE_BY_FORM_TYPE,
  feeStatusFor,
  feeStatusForRecords,
  feeStatusForSubmissionStatus,
  isStampableTable,
  sessionStampTarget,
} from "@/lib/payment-linkage";

// The rule that says which record a Stripe payment belongs to, and what fee
// status staff read off it. Both halves are shared by the two Stripe routes and
// the admin pages, so a drift here is a payment nobody can match to paperwork.

describe("sessionStampTarget — where a Checkout session id is stamped", () => {
  it("stamps every payment type on the record it pays for", () => {
    const cases: Array<[string, string, string]> = [
      ["testing_preregistration", "testing_requests", "tr-1"],
      ["reciprocity_request", "reciprocity_requests", "rr-1"],
      ["application_fee", "applications", "app-1"],
      ["certification_sync", "applications", "app-sync-1"],
      ["invoice", "invoices", "inv-1"],
    ];
    for (const [formType, table, id] of cases) {
      const target = sessionStampTarget(formType, table, id);
      expect(target, `${formType} must resolve a stamp target`).toBeTruthy();
      expect(target!.table).toBe(table);
      expect(target!.id).toBe(id);
      expect(target!.scopeToMember).toBe(true);
    }
  });

  it("keeps the exam request's awaiting_payment status guard, and only that one", () => {
    // Chunk 12's behaviour: the stamp must not touch a request staff have
    // already moved on to processing / pre_registered / cancelled.
    expect(sessionStampTarget("testing_preregistration", "testing_requests", "tr-1")!.requireStatus)
      .toBe("awaiting_payment");
    // An application or invoice can legitimately be stamped in any state — the
    // reference is how staff find the payment, whatever the record's status.
    expect(sessionStampTarget("application_fee", "applications", "app-1")!.requireStatus).toBeUndefined();
    expect(sessionStampTarget("invoice", "invoices", "inv-1")!.requireStatus).toBeUndefined();
  });

  it("stamps nothing for an ad-hoc catalog purchase, which settles no record", () => {
    // A printed certificate copy has only its payment_submissions intake row,
    // which both checkout routes stamp directly.
    expect(sessionStampTarget("general_payment", null, null)).toBeNull();
    expect(sessionStampTarget("general_payment", "applications", "app-1")).toBeNull();
  });

  it("stamps nothing when form_type and linked_record_type disagree", () => {
    // The shape a tampered or half-written session would have: requiring the
    // two server-set keys to AGREE means a mismatched pair writes nowhere.
    expect(sessionStampTarget("invoice", "applications", "app-1")).toBeNull();
    expect(sessionStampTarget("application_fee", "invoices", "inv-1")).toBeNull();
    expect(sessionStampTarget("testing_preregistration", "reciprocity_requests", "rr-1")).toBeNull();
  });

  it("stamps nothing without a record id, however it is spelled", () => {
    expect(sessionStampTarget("application_fee", "applications", "")).toBeNull();
    expect(sessionStampTarget("application_fee", "applications", "   ")).toBeNull();
    expect(sessionStampTarget("application_fee", "applications", null)).toBeNull();
    expect(sessionStampTarget("", "applications", "app-1")).toBeNull();
    expect(sessionStampTarget(null, null, null)).toBeNull();
  });

  it("only ever names a table the webhook is allowed to write", () => {
    for (const table of Object.values(RECORD_TABLE_BY_FORM_TYPE)) {
      expect(isStampableTable(table)).toBe(true);
    }
    expect(isStampableTable("profiles")).toBe(false);
    expect(isStampableTable("payments")).toBe(false);
    expect(isStampableTable("")).toBe(false);
    expect(isStampableTable(null)).toBe(false);
  });
});

describe("fee status staff see", () => {
  it("maps each payment_submissions status to a fee status", () => {
    expect(feeStatusForSubmissionStatus("paid")).toBe("paid");
    expect(feeStatusForSubmissionStatus("refunded")).toBe("refunded");
    expect(feeStatusForSubmissionStatus("checkout_created")).toBe("in_checkout");
    expect(feeStatusForSubmissionStatus("draft")).toBe("unpaid");
    expect(feeStatusForSubmissionStatus("cancelled")).toBe("unpaid");
    expect(feeStatusForSubmissionStatus(null)).toBe("unpaid");
    expect(feeStatusForSubmissionStatus("PAID")).toBe("paid");
  });

  it("reads a refunded fee as refunded, never as paid", () => {
    // The precedent from src/lib/testing-requests.ts: a refund is checked
    // BEFORE paid, because the records around a refunded payment keep their
    // paid-shaped values. A status that collapsed the two would tell staff
    // money is in hand that has already gone back out.
    const byRecord = feeStatusForRecords([
      { linked_record_id: "app-1", status: "paid" },
      { linked_record_id: "app-1", status: "refunded" },
    ]);
    expect(feeStatusFor(byRecord, "app-1")).toBe("refunded");

    // Order of the rows must not change the answer.
    const reversed = feeStatusForRecords([
      { linked_record_id: "app-1", status: "refunded" },
      { linked_record_id: "app-1", status: "paid" },
    ]);
    expect(feeStatusFor(reversed, "app-1")).toBe("refunded");
  });

  it("lets a settled fee win over an abandoned checkout on the same record", () => {
    // A member who abandons Stripe Checkout leaves a checkout_created row
    // behind and starts a new session; the settled one is the truth.
    const byRecord = feeStatusForRecords([
      { linked_record_id: "app-2", status: "checkout_created" },
      { linked_record_id: "app-2", status: "paid" },
      { linked_record_id: "app-2", status: "cancelled" },
    ]);
    expect(feeStatusFor(byRecord, "app-2")).toBe("paid");
  });

  it("shows an in-flight checkout rather than a bare unpaid", () => {
    const byRecord = feeStatusForRecords([
      { linked_record_id: "app-3", status: "checkout_created" },
      { linked_record_id: "app-3", status: "draft" },
    ]);
    expect(feeStatusFor(byRecord, "app-3")).toBe("in_checkout");
  });

  it("keeps records apart", () => {
    const byRecord = feeStatusForRecords([
      { linked_record_id: "app-a", status: "paid" },
      { linked_record_id: "app-b", status: "draft" },
    ]);
    expect(feeStatusFor(byRecord, "app-a")).toBe("paid");
    expect(feeStatusFor(byRecord, "app-b")).toBe("unpaid");
  });

  it("defaults to unpaid, never to a blank, when nothing is on file", () => {
    // A dash reads as "not applicable"; an unpaid fee is very much applicable,
    // which is the gap the consultant saw as "the Fee column shows dashes".
    const byRecord = feeStatusForRecords([]);
    expect(feeStatusFor(byRecord, "app-missing")).toBe("unpaid");
    expect(feeStatusFor(byRecord, null)).toBe("unpaid");
    expect(feeStatusFor(byRecord, "")).toBe("unpaid");
  });

  it("ignores intake rows with no linked record", () => {
    const byRecord = feeStatusForRecords([
      { linked_record_id: null, status: "paid" },
      { linked_record_id: "", status: "paid" },
    ]);
    expect(byRecord.size).toBe(0);
  });

  it("gives every fee status a label and a tone to render", () => {
    for (const status of ["paid", "refunded", "in_checkout", "unpaid"] as const) {
      expect(FEE_STATUS_META[status].label).toBeTruthy();
      expect(FEE_STATUS_META[status].tone).toBeTruthy();
    }
    expect(FEE_STATUS_META.refunded.label).not.toBe(FEE_STATUS_META.paid.label);
  });
});
