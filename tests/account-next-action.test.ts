import { describe, it, expect } from "vitest";
import { nextAction, type NextActionInput } from "@/app/(portal)/account/next-action";
import {
  certificationHubHref,
  initialWorkflowForCredential,
  parseCertificationPath,
  renewalWorkflowForCredential,
  workflowForCredential,
} from "@/components/portal/certification-links";
import { catalogPriceText, priceText, pricedFeeLabel } from "@/components/portal/fee-labels";
import { getProductBySlug } from "@/lib/catalog";
import { FORM_WORKFLOWS, getFormWorkflow } from "@/lib/form-library";

// The "Start here" card on the member dashboard: one action, the most pressing.
describe("nextAction — the single thing the dashboard asks for first", () => {
  const holder: NextActionInput = { standing: "active", profileCompleteness: 100 };

  it("nothing waiting: no card", () => {
    expect(nextAction(holder)).toBeNull();
  });

  it("a document ABCAC asked for comes before everything else", () => {
    const action = nextAction({
      ...holder,
      openDocumentRequests: 2,
      unreadMessages: 3,
      unpaidInvoices: { count: 1, totalCents: 15000 },
      ceuHoursRemaining: 14,
    });
    expect(action).toMatchObject({ kind: "documents", href: "/account/documents", cta: "Upload documents" });
    expect(action?.title).toBe("Upload the 2 documents ABCAC requested");
  });

  it("then what staff sent back, with that item's own wording and link (arrow dropped from the button)", () => {
    const action = nextAction({
      ...holder,
      sentBack: [{ title: "1 CEU entry was not accepted", detail: "See the note.", href: "/account/ceus", cta: "Review →" }],
      unreadMessages: 1,
    });
    expect(action).toEqual({ kind: "sent_back", title: "1 CEU entry was not accepted", detail: "See the note.", href: "/account/ceus", cta: "Review" });
  });

  it("then an unread message, then money owed (exam before invoice)", () => {
    const owing = { ...holder, examsAwaitingPayment: 1, unpaidInvoices: { count: 2, totalCents: 30000 } };
    expect(nextAction({ ...owing, unreadMessages: 1 })).toMatchObject({ kind: "messages", href: "/account/messages", cta: "Read message" });
    expect(nextAction(owing)).toMatchObject({ kind: "pay_exam", href: "/account/testing", cta: "Complete payment" });
    expect(nextAction({ ...owing, examsAwaitingPayment: 0 })).toMatchObject({
      kind: "pay_invoice",
      title: "Pay your 2 invoices — $300.00 due",
      href: "/account/invoices",
      cta: "Pay invoices",
    });
  });

  it("payments off: no 'pay' button wording, and it says how the item gets marked paid", () => {
    const invoice = nextAction({ ...holder, unpaidInvoices: { count: 1, totalCents: 15000 }, onlinePaymentsOpen: false });
    expect(invoice).toMatchObject({ kind: "pay_invoice", href: "/account/invoices", cta: "See invoice and how to pay" });
    expect(invoice?.detail).toMatch(/check or money order/);
    expect(invoice?.detail).toMatch(/staff mark it paid/);
    const exam = nextAction({ ...holder, examsAwaitingPayment: 1, onlinePaymentsOpen: false });
    expect(exam).toMatchObject({ kind: "pay_exam", href: "/account/testing", cta: "See amount and how to pay" });
    expect(exam?.detail).toMatch(/check or money order/);
    for (const action of [invoice, exam]) expect(action?.cta).not.toMatch(/^pay\b|complete payment/i);
  });

  it("a saved draft is finished before anything new is started", () => {
    expect(nextAction({ standing: "none", certApplicationStatus: "draft" })).toMatchObject({
      kind: "finish_application",
      href: "/account/applications",
    });
  });

  it("former holder: renew, opened on Recertification — unless a renewal is already with ABCAC", () => {
    expect(nextAction({ standing: "lapsed" })).toMatchObject({ kind: "reinstate", href: "/account/certification?path=renewal" });
    expect(nextAction({ standing: "lapsed", certApplicationStatus: "submitted" })).toBeNull();
  });

  it("a credential due soon: renew it, with the credential already chosen", () => {
    expect(nextAction({ ...holder, expiring: [{ cert_type: "CADAC" }], ceuHoursRemaining: 14 })).toMatchObject({
      kind: "renew",
      title: "Renew your CADAC",
      href: "/account/certification?path=renewal&credential=CADAC",
      cta: "Start renewal",
    });
    expect(nextAction({ ...holder, expiring: [{ cert_type: "CADAC" }, { cert_type: "CCS" }] })).toMatchObject({
      kind: "renew",
      href: "/account/renewals",
    });
    // The renewal packet is already with ABCAC: do not ask for another.
    expect(nextAction({ ...holder, expiring: [{ cert_type: "CADAC" }], certApplicationStatus: "under_review" })).toBeNull();
  });

  it("not certified, nothing filed: start an application — but not for an exam-only candidate or while one is in review", () => {
    expect(nextAction({ standing: "none" })).toMatchObject({ kind: "apply", href: "/account/certification?path=initial" });
    expect(nextAction({ standing: "none", hasExamRequest: true })).toBeNull();
    expect(nextAction({ standing: "none", certApplicationStatus: "under_review" })).toBeNull();
  });

  it("application approved but no credential yet: point at the exam, never at a second application", () => {
    expect(nextAction({ standing: "none", certApplicationStatus: "approved" })).toMatchObject({ kind: "exam", href: "/account/testing" });
    expect(nextAction({ standing: "none", certApplicationStatus: "approved", hasExamRequest: true })).toBeNull();
    // A declined application can be started again.
    expect(nextAction({ standing: "none", certApplicationStatus: "rejected" })).toMatchObject({ kind: "apply" });
  });

  it("CEU hours only count for a holder; the profile comes last", () => {
    expect(nextAction({ ...holder, ceuHoursRemaining: 1, profileCompleteness: 50 })).toMatchObject({
      kind: "ceus",
      title: "Log 1 more CEU hour",
      href: "/account/ceus",
    });
    expect(nextAction({ standing: "none", hasExamRequest: true, ceuHoursRemaining: 14, profileCompleteness: 57 })).toMatchObject({
      kind: "profile",
      href: "/account/profile",
    });
  });

  it("every action links inside the member portal", () => {
    const inputs: NextActionInput[] = [
      { standing: "active", openDocumentRequests: 1 },
      { standing: "active", unreadMessages: 1 },
      { standing: "active", examsAwaitingPayment: 1 },
      { standing: "active", unpaidInvoices: { count: 1, totalCents: 0 } },
      { standing: "none", certApplicationStatus: "draft" },
      { standing: "lapsed" },
      { standing: "active", expiring: [{ cert_type: "CPS" }] },
      { standing: "none" },
      { standing: "active", ceuHoursRemaining: 3 },
      { standing: "active", profileCompleteness: 10 },
    ];
    for (const input of inputs) {
      const action = nextAction(input);
      expect(action, JSON.stringify(input)).not.toBeNull();
      expect(action!.href.startsWith("/account/")).toBe(true);
      expect(action!.cta).not.toMatch(/→/);
    }
  });
});

describe("links into the Certification hub", () => {
  it("maps a held credential to its recertification packet", () => {
    for (const type of ["CAC", "CADAC", "AADC", " cadac "]) expect(renewalWorkflowForCredential(type)).toBe("renewal:counselor");
    expect(renewalWorkflowForCredential("CCS")).toBe("renewal:ccs");
    expect(renewalWorkflowForCredential("CPS")).toBe("renewal:cps");
    // PR-A has no recertification packet; unknown and empty values preselect nothing.
    for (const type of ["PRA", "XYZ", "", null, undefined]) expect(renewalWorkflowForCredential(type)).toBe("");
  });

  it("maps a credential to its initial packet", () => {
    expect(initialWorkflowForCredential("CAC")).toBe("initial:cac");
    expect(initialWorkflowForCredential("PR-A")).toBe("initial:pra");
    expect(initialWorkflowForCredential("nope")).toBe("");
    expect(workflowForCredential(null, "CAC")).toBe("");
  });

  it("only ever names packets the forms page knows", () => {
    for (const type of ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS", "PRA"]) {
      const initial = initialWorkflowForCredential(type);
      expect(getFormWorkflow(initial), `initial ${type}`).toBeDefined();
      const renewal = renewalWorkflowForCredential(type);
      if (renewal) expect(getFormWorkflow(renewal), `renewal ${type}`).toBeDefined();
    }
    // …and every initial / renewal packet can be reached from a credential.
    const reachable = new Set(
      ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS", "PRA"].flatMap((t) => [initialWorkflowForCredential(t), renewalWorkflowForCredential(t)]),
    );
    for (const workflow of FORM_WORKFLOWS.filter((w) => w.category === "initial" || w.category === "renewal")) {
      expect(reachable.has(workflow.key), workflow.key).toBe(true);
    }
  });

  it("builds the hub link; an unknown credential still opens the right path", () => {
    expect(certificationHubHref("renewal", "CADAC")).toBe("/account/certification?path=renewal&credential=CADAC");
    expect(certificationHubHref("renewal", "PRA")).toBe("/account/certification?path=renewal");
    expect(certificationHubHref("renewal")).toBe("/account/certification?path=renewal");
    expect(certificationHubHref("initial", "CPS")).toBe("/account/certification?path=initial&credential=CPS");
  });

  it("reads ?path= strictly", () => {
    expect(parseCertificationPath("renewal")).toBe("renewal");
    expect(parseCertificationPath("initial")).toBe("initial");
    for (const value of ["", "Renewal", "x", null, undefined]) expect(parseCertificationPath(value)).toBeNull();
  });
});

describe("fee wording comes from the product catalog", () => {
  it("formats whole and fractional dollars", () => {
    expect(priceText(150)).toBe("$150");
    expect(priceText(12.5)).toBe("$12.50");
  });

  it("quotes the catalog price, and nothing for an unknown product", () => {
    const renewal = getProductBySlug("certification-renewal-2-year-credential-renewal-fee")!;
    expect(catalogPriceText(renewal.slug)).toBe(priceText(renewal.price));
    expect(catalogPriceText("no-such-product")).toBeNull();
  });

  it("labels a fee button with its price, as Application Status does", () => {
    const product = getProductBySlug("initial-certification-full-application-exam-fee")!;
    expect(pricedFeeLabel("Application + in-person exam fee", product.slug)).toBe(
      `Application + in-person exam fee — $${product.price.toFixed(2)}`,
    );
    expect(pricedFeeLabel("Some fee", "no-such-product")).toBe("Some fee");
  });
});

describe("no typed-in dollar amounts on the pages this review touched", () => {
  it("the certification hub, dashboard and checkout form take their prices from the catalog", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "..");
    for (const file of [
      "src/components/certification-hub.tsx",
      "src/app/(portal)/account/page.tsx",
      "src/app/(portal)/account/certification/page.tsx",
      "src/components/checkout-form.tsx",
    ]) {
      const source = readFileSync(path.join(root, file), "utf8")
        // comments may quote an example amount
        .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(source.match(/\$\d/g) ?? [], file).toEqual([]);
    }
  });
});
