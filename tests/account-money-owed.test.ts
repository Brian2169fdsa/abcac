import { describe, it, expect } from "vitest";
import { examsAwaitingPayment, isInvoiceUnpaid, summarizeUnpaidInvoices } from "@/app/(portal)/account/money-owed";
import { buildDecisionActionItems } from "@/app/(portal)/account/staff-decisions";
import { buildMemberPlan } from "@/lib/member-plan";

describe("isInvoiceUnpaid", () => {
  it("counts unpaid / open / overdue / unknown statuses as owed", () => {
    for (const status of ["unpaid", "open", "overdue", "UNPAID", null, undefined, ""]) {
      expect(isInvoiceUnpaid({ status })).toBe(true);
    }
  });

  it("does not count paid, voided, refunded or disputed invoices", () => {
    for (const status of ["paid", "void", "voided", "canceled", "cancelled", "refunded", "partially_refunded", "disputed", "dispute_lost"]) {
      expect(isInvoiceUnpaid({ status })).toBe(false);
    }
    expect(isInvoiceUnpaid(null)).toBe(false);
  });
});

describe("summarizeUnpaidInvoices", () => {
  it("counts and totals only the invoices still owed", () => {
    expect(
      summarizeUnpaidInvoices([
        { id: "a", status: "unpaid", amount_cents: 15000 },
        { id: "b", status: "paid", amount_cents: 9900 },
        { id: "c", status: "open", amount_cents: 2500 },
        { id: "d", status: "refunded", amount_cents: 5000 },
        { id: "e", status: "voided", amount_cents: 5000 },
      ]),
    ).toEqual({ count: 2, totalCents: 17500 });
  });

  it("ignores missing or nonsense amounts and tolerates null input", () => {
    expect(summarizeUnpaidInvoices([{ status: "unpaid", amount_cents: null }, { status: "unpaid", amount_cents: -5 }])).toEqual({ count: 2, totalCents: 0 });
    expect(summarizeUnpaidInvoices(null)).toEqual({ count: 0, totalCents: 0 });
    expect(summarizeUnpaidInvoices(undefined)).toEqual({ count: 0, totalCents: 0 });
  });
});

describe("examsAwaitingPayment", () => {
  it("counts only requests saved but not paid", () => {
    expect(
      examsAwaitingPayment([
        { status: "awaiting_payment" },
        { status: "paid" },
        { status: "awaiting_payment" },
        { status: "cancelled" },
        { status: null },
      ]),
    ).toBe(2);
    expect(examsAwaitingPayment(null)).toBe(0);
  });
});

// The dashboard feeds the same staff-decision items to the Action Items list
// and to the Next Steps plan; this is that wiring, end to end.
describe("Next Steps agrees with the dashboard Action Items", () => {
  const asOf = new Date("2026-06-10T00:00:00Z");
  const items = buildDecisionActionItems({
    asOf,
    ceus: [{ id: "c1", status: "rejected", course_name: "Ethics 101", submitted_at: "2026-06-01T00:00:00Z", reviewed_at: "2026-06-05T00:00:00Z" }],
    documents: [
      { id: "d1", status: "needs_revision", document_type: "ID", uploaded_at: "2026-01-01T00:00:00Z", reviewed_at: "2026-01-05T00:00:00Z" },
      { id: "d2", status: "rejected", document_type: "Education Verification", uploaded_at: "2026-06-01T00:00:00Z", reviewed_at: "2026-06-05T00:00:00Z" },
    ],
    applications: [{ id: "a1", status: "rejected", app_type: "initial", cert_type: "CAC", submitted_at: "2026-06-01T00:00:00Z", reviewed_at: "2026-06-05T00:00:00Z" }],
  });

  it("produces a step for the rejected CEU, the documents, and the rejected application", () => {
    expect(items.map((i) => i.id)).toEqual(["rejected-ceus", "documents-need-attention", "application-not-approved"]);
    const steps = buildMemberPlan({
      profileCompleteness: 100,
      accountStatus: "rejected",
      certifications: [],
      ceuCompliance: { compliant: false, remaining: 40, requiredTotal: 40, totalApproved: 0 },
      missingDocuments: 0,
      attentionItems: items,
      unpaidInvoices: summarizeUnpaidInvoices([{ status: "unpaid", amount_cents: 15000 }]),
      examsAwaitingPayment: examsAwaitingPayment([{ status: "awaiting_payment" }]),
      asOf,
    });
    for (const item of items) {
      expect(steps.find((s) => s.id === item.id)).toMatchObject({ title: item.title, href: item.href });
    }
    expect(steps.find((s) => s.id === "documents-need-attention")!.title).toBe("2 documents need your attention");
    expect(steps.map((s) => s.id)).toContain("pay-invoices");
    expect(steps.map((s) => s.id)).toContain("pay-exam-registration");
  });
});
