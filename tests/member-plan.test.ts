import { describe, it, expect } from "vitest";
import {
  buildMemberPlan,
  isPlanComplete,
  type MemberPlanInput,
  type PlanCeuCompliance,
} from "@/lib/member-plan";

const compliantCeu: PlanCeuCompliance = {
  compliant: true,
  remaining: 0,
  requiredTotal: 40,
  totalApproved: 40,
};

const emptyCeu: PlanCeuCompliance = {
  compliant: false,
  remaining: 40,
  requiredTotal: 40,
  totalApproved: 0,
};

function base(overrides: Partial<MemberPlanInput> = {}): MemberPlanInput {
  return {
    profileCompleteness: 0,
    accountStatus: "none",
    certifications: [],
    ceuCompliance: emptyCeu,
    missingDocuments: 0,
    asOf: new Date("2026-06-08T00:00:00Z"),
    ...overrides,
  };
}

describe("buildMemberPlan ordering", () => {
  it("returns steps in the canonical certification order", () => {
    const steps = buildMemberPlan(
      base({
        profileCompleteness: 100,
        accountStatus: "active",
        certifications: [
          { cert_type: "CAC", status: "active", expiration_date: "2027-01-01" },
        ],
        ceuCompliance: emptyCeu,
        missingDocuments: 2,
      }),
    );
    expect(steps.map((s) => s.id)).toEqual([
      "complete-profile",
      "submit-application",
      "upload-documents",
      "earn-ceus",
      "renew-certification",
    ]);
  });

  it("omits CEU and renewal steps for a brand-new member with no active cert", () => {
    const steps = buildMemberPlan(base());
    expect(steps.map((s) => s.id)).toEqual([
      "complete-profile",
      "submit-application",
      "upload-documents",
    ]);
  });
});

describe("done vs todo detection", () => {
  it("marks profile done at 100% and todo at 0%", () => {
    const todo = buildMemberPlan(base({ profileCompleteness: 0 }));
    expect(todo[0].status).toBe("todo");

    const partial = buildMemberPlan(base({ profileCompleteness: 60 }));
    expect(partial[0].status).toBe("in_progress");

    const done = buildMemberPlan(base({ profileCompleteness: 100 }));
    expect(done[0].status).toBe("done");
  });

  it("marks the application step done when approved/active", () => {
    const submitted = buildMemberPlan(base({ accountStatus: "submitted" }));
    const appStep = submitted.find((s) => s.id === "submit-application")!;
    expect(appStep.status).toBe("in_progress");

    const approved = buildMemberPlan(base({ accountStatus: "approved" }));
    expect(approved.find((s) => s.id === "submit-application")!.status).toBe("done");
  });

  it("marks documents done only when none are missing", () => {
    const missing = buildMemberPlan(base({ missingDocuments: 3 }));
    const step = missing.find((s) => s.id === "upload-documents")!;
    expect(step.status).toBe("todo");
    expect(step.title).toContain("3 requested documents");
    expect(step.priority).toBe("high");

    const none = buildMemberPlan(base({ missingDocuments: 0 }));
    expect(none.find((s) => s.id === "upload-documents")!.status).toBe("done");
  });
});

describe("CEU shortfall step", () => {
  it("shows the remaining hours when an active cert is short on CEUs", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [{ status: "active", expiration_date: "2028-01-01" }],
        ceuCompliance: { compliant: false, remaining: 12, requiredTotal: 40, totalApproved: 28 },
      }),
    );
    const ceu = steps.find((s) => s.id === "earn-ceus")!;
    expect(ceu.status).toBe("in_progress");
    expect(ceu.title).toContain("12 more CEU hours");
    expect(ceu.detail).toContain("28 of 40");
  });

  it("marks CEUs done when compliant", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [{ status: "active", expiration_date: "2028-01-01" }],
        ceuCompliance: compliantCeu,
      }),
    );
    expect(steps.find((s) => s.id === "earn-ceus")!.status).toBe("done");
  });
});

describe("renewal-due step with dates", () => {
  it("flags an upcoming renewal within the window as high priority with a due date", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [{ status: "active", expiration_date: "2026-07-01" }],
        ceuCompliance: compliantCeu,
      }),
    );
    const renew = steps.find((s) => s.id === "renew-certification")!;
    expect(renew.dueDate).toBe("2026-07-01");
    expect(renew.priority).toBe("high");
    expect(renew.detail).toContain("expires in");
  });

  it("flags a lapsed credential as overdue", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [{ status: "active", expiration_date: "2026-01-01" }],
        ceuCompliance: compliantCeu,
      }),
    );
    const renew = steps.find((s) => s.id === "renew-certification")!;
    expect(renew.title).toContain("lapsed");
    expect(renew.priority).toBe("high");
    expect(renew.detail).toContain("lapsed");
  });

  it("uses the soonest expiration among multiple active certs", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [
          { status: "active", expiration_date: "2029-01-01" },
          { status: "active", expiration_date: "2026-09-01" },
        ],
        ceuCompliance: compliantCeu,
      }),
    );
    expect(steps.find((s) => s.id === "renew-certification")!.dueDate).toBe("2026-09-01");
  });

  it("treats a far-off renewal as not-yet-actionable (todo, low priority)", () => {
    const steps = buildMemberPlan(
      base({
        certifications: [{ status: "active", expiration_date: "2030-01-01" }],
        ceuCompliance: compliantCeu,
      }),
    );
    const renew = steps.find((s) => s.id === "renew-certification")!;
    expect(renew.status).toBe("todo");
    expect(renew.priority).toBe("low");
  });
});

describe("isPlanComplete", () => {
  it("is true only when every step is done", () => {
    const allDone = buildMemberPlan(
      base({
        profileCompleteness: 100,
        accountStatus: "approved",
        certifications: [{ status: "active", expiration_date: "2030-01-01" }],
        ceuCompliance: compliantCeu,
        missingDocuments: 0,
      }),
    );
    // The far-off renewal stays "todo", so the plan is not fully complete —
    // that's intentional (renewal is an ongoing obligation).
    expect(isPlanComplete(allDone)).toBe(false);

    const noCertDone = buildMemberPlan(
      base({ profileCompleteness: 100, accountStatus: "approved", missingDocuments: 0 }),
    );
    expect(isPlanComplete(noCertDone)).toBe(true);

    expect(isPlanComplete([])).toBe(false);
  });
});

describe("application step follows the real applications.status values", () => {
  it("treats under_review and pending_payment as in progress", () => {
    for (const accountStatus of ["under_review", "pending_payment", "submitted"] as const) {
      const step = buildMemberPlan(base({ accountStatus })).find((s) => s.id === "submit-application")!;
      expect(step.status).toBe("in_progress");
      expect(step.title).toBe("Application under review");
      expect(step.href).toBe("/account/applications");
    }
  });

  it("does not call an unsent draft 'under review'", () => {
    const step = buildMemberPlan(base({ accountStatus: "draft" })).find((s) => s.id === "submit-application")!;
    expect(step.status).toBe("in_progress");
    expect(step.title).toBe("Finish and submit your application");
    expect(step.href).toBe("/account/applications");
  });

  it("tells a member whose application was rejected to start a new one", () => {
    const step = buildMemberPlan(base({ accountStatus: "rejected" })).find((s) => s.id === "submit-application")!;
    expect(step.status).toBe("todo");
    expect(step.title).toBe("Submit a new certification application");
    expect(step.detail).toMatch(/not approved/);
    expect(step.href).toBe("/account/certification");
  });

  it("links a brand-new member straight to the Certification hub", () => {
    const step = buildMemberPlan(base()).find((s) => s.id === "submit-application")!;
    expect(step.href).toBe("/account/certification");
  });
});

describe("staff-decision steps (same items as the dashboard Action Items)", () => {
  const attentionItems = [
    { id: "rejected-ceus", title: "1 CEU entry was not approved", detail: "Open the CEU Tracker to see ABCAC's note on it.", href: "/account/ceus", cta: "Review →" },
    { id: "documents-need-attention", title: "2 documents need your attention", detail: "ABCAC did not accept some documents as uploaded.", href: "/account/documents", cta: "Review →" },
    { id: "application-not-approved", title: "Your CAC application was not approved", detail: "Open Application Status for the reviewer note.", href: "/account/applications", cta: "View →" },
  ];

  it("adds one high-priority todo step per item, with the item's own wording and link", () => {
    const steps = buildMemberPlan(base({ attentionItems }));
    for (const item of attentionItems) {
      const step = steps.find((s) => s.id === item.id)!;
      expect(step).toMatchObject({ title: item.title, detail: item.detail, href: item.href, status: "todo", priority: "high" });
    }
  });

  it("places them after the documents step and before CEUs / renewal", () => {
    const steps = buildMemberPlan(
      base({
        accountStatus: "active",
        certifications: [{ cert_type: "CAC", status: "active", expiration_date: "2027-01-01" }],
        attentionItems,
      }),
    );
    expect(steps.map((s) => s.id)).toEqual([
      "complete-profile",
      "submit-application",
      "upload-documents",
      "rejected-ceus",
      "documents-need-attention",
      "application-not-approved",
      "earn-ceus",
      "renew-certification",
    ]);
  });

  it("ignores duplicates and malformed items, and adds nothing when there are none", () => {
    const steps = buildMemberPlan(
      base({ attentionItems: [attentionItems[0], attentionItems[0], { id: "", title: "x", detail: "", href: "/" }] }),
    );
    expect(steps.filter((s) => s.id === "rejected-ceus")).toHaveLength(1);
    expect(steps).toHaveLength(4);
    expect(buildMemberPlan(base({ attentionItems: [] }))).toHaveLength(3);
  });

  it("keeps the plan from reading as complete while something is sent back", () => {
    const done = base({ profileCompleteness: 100, accountStatus: "approved" });
    expect(isPlanComplete(buildMemberPlan(done))).toBe(true);
    expect(isPlanComplete(buildMemberPlan({ ...done, attentionItems: [attentionItems[1]] }))).toBe(false);
  });
});

describe("money-owed steps", () => {
  it("adds an unpaid-invoice step with the count and amount due", () => {
    const step = buildMemberPlan(base({ unpaidInvoices: { count: 2, totalCents: 17500 } })).find((s) => s.id === "pay-invoices")!;
    expect(step.title).toBe("Pay 2 unpaid invoices");
    expect(step.detail).toContain("$175.00 due");
    expect(step.href).toBe("/account/invoices");
    expect(step.status).toBe("todo");
    expect(step.priority).toBe("high");
  });

  it("uses the singular and omits an unknown amount", () => {
    const step = buildMemberPlan(base({ unpaidInvoices: { count: 1, totalCents: 0 } })).find((s) => s.id === "pay-invoices")!;
    expect(step.title).toBe("Pay 1 unpaid invoice");
    expect(step.detail).not.toContain("$");
  });

  it("adds an exam-awaiting-payment step linking to Exam Registration", () => {
    const one = buildMemberPlan(base({ examsAwaitingPayment: 1 })).find((s) => s.id === "pay-exam-registration")!;
    expect(one.title).toBe("Complete payment for your exam registration");
    expect(one.href).toBe("/account/testing");
    expect(one.status).toBe("in_progress");
    const two = buildMemberPlan(base({ examsAwaitingPayment: 2 })).find((s) => s.id === "pay-exam-registration")!;
    expect(two.title).toBe("Complete payment for 2 exam registrations");
  });

  it("adds neither step when nothing is owed", () => {
    const ids = buildMemberPlan(base({ unpaidInvoices: { count: 0, totalCents: 0 }, examsAwaitingPayment: 0 })).map((s) => s.id);
    expect(ids).not.toContain("pay-invoices");
    expect(ids).not.toContain("pay-exam-registration");
  });

  it("while online payment is off, says the item is saved, how to pay, and that staff mark it paid", () => {
    const steps = buildMemberPlan(
      base({ unpaidInvoices: { count: 1, totalCents: 5000 }, examsAwaitingPayment: 1, onlinePaymentsOpen: false }),
    );
    const invoice = steps.find((s) => s.id === "pay-invoices")!;
    expect(invoice.detail).toMatch(/check or money order/);
    expect(invoice.detail).toMatch(/staff will mark it paid/);
    // No pay button on the invoice list while payments are off.
    expect(invoice.href).toBe("/account/payments");
    const exam = steps.find((s) => s.id === "pay-exam-registration")!;
    expect(exam.detail).toMatch(/saved/);
    expect(exam.detail).toMatch(/check or money order/);
    expect(exam.detail).toMatch(/mark it paid/);
    expect(exam.href).toBe("/account/testing");
  });

  it("does not mention offline payment while online payment is on", () => {
    const steps = buildMemberPlan(base({ unpaidInvoices: { count: 1, totalCents: 5000 }, examsAwaitingPayment: 1 }));
    for (const id of ["pay-invoices", "pay-exam-registration"]) {
      expect(steps.find((s) => s.id === id)!.detail).not.toMatch(/money order/);
    }
  });
});
