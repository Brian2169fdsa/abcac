import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

let active: FakeClient;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => active.client,
}));
const dispatchMock = vi.fn(async () => ({ status: "auto_executed" as const }));
vi.mock("@/lib/automation/dispatch", () => ({
  dispatch: (...a: unknown[]) => dispatchMock(...(a as [])),
}));

import {
  paymentAlreadyTied,
  paymentReconciliationRule,
  unsettledLinkedRecord,
} from "@/lib/automation/workflows/payment-reconciliation";
import {
  certificateIssuanceRule,
  renewalTargetExpiration,
  renewalCycleMonths,
  currentTermStart,
} from "@/lib/automation/workflows/certificate-issuance";
import { reciprocityRule } from "@/lib/automation/workflows/reciprocity";
import { refundVoidRule } from "@/lib/automation/workflows/refund-void";
import { REGISTRY } from "@/lib/automation/registry";
import { decideRenewal, priorApprovalsFromAudit } from "@/app/(admin)/admin/renewals/renewal-approval";
import {
  sweepPaymentReconciliation,
  sweepCertificateIssuance,
  sweepReciprocity,
  runAutomationSweep,
} from "@/lib/automation/sweep";

const daysAhead = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function client(map: (t: string, op: Op) => QueryResult): FakeClient {
  return makeClient({ id: "admin" }, map);
}

// ── payment_reconciliation rule ───────────────────────────────────────────────
describe("paymentReconciliationRule", () => {
  const INPUT = { workflow: "payment_reconciliation", entityType: "payment", entityId: "pay-1" };
  const PAYMENT = {
    id: "pay-1",
    member_id: "m1",
    status: "paid",
    amount_cents: 15000,
    stripe_session_id: "cs_123",
    product_name: "Biennial renewal",
  };

  it("returns null for missing / memberless / not-completed payments", async () => {
    expect(await paymentReconciliationRule(client(() => ({ data: null })).client, INPUT)).toBeNull();
    expect(
      await paymentReconciliationRule(
        client((t) => (t === "payments" ? { data: { ...PAYMENT, member_id: null } } : { data: null })).client,
        INPUT,
      ),
    ).toBeNull();
    expect(
      await paymentReconciliationRule(
        client((t) => (t === "payments" ? { data: { ...PAYMENT, status: "refunded" } } : { data: null })).client,
        INPUT,
      ),
    ).toBeNull();
  });

  it("returns null when no unpaid invoice matches the amount", async () => {
    const c = client((t) => {
      if (t === "payments") return { data: PAYMENT };
      if (t === "invoices") return { data: [] };
      return { data: null };
    });
    expect(await paymentReconciliationRule(c.client, INPUT)).toBeNull();
  });

  it("auto-marks the invoice paid when exactly one unpaid invoice matches", async () => {
    const c = client((t) => {
      if (t === "payments") return { data: PAYMENT };
      if (t === "invoices")
        return { data: [{ id: "inv-1", invoice_number: "INV-2026-0042", status: "unpaid", amount_cents: 15000 }] };
      return { data: null };
    });
    const r = await paymentReconciliationRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.handler).toBe("mark_invoice_paid");
    expect(r?.action?.args).toMatchObject({ invoiceId: "inv-1", memberId: "m1", stripeSessionId: "cs_123" });
    expect(String(r?.summary)).toContain("INV-2026-0042");
  });

  it("escalates an ambiguous multi-invoice match with no action", async () => {
    const c = client((t) => {
      if (t === "payments") return { data: PAYMENT };
      if (t === "invoices")
        return {
          data: [
            { id: "inv-1", invoice_number: "INV-A", status: "unpaid", amount_cents: 15000 },
            { id: "inv-2", invoice_number: "INV-B", status: "unpaid", amount_cents: 15000 },
          ],
        };
      return { data: null };
    });
    const r = await paymentReconciliationRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("ambiguous_invoice_match");
    expect(String(r?.summary)).toContain("INV-A");
    expect(String(r?.summary)).toContain("INV-B");
  });

  // A payment that already paid for something must never close another invoice.
  const ONE_MATCH = [{ id: "inv-1", invoice_number: "INV-2026-0042", status: "unpaid", amount_cents: 15000 }];
  it.each([
    ["an offline payment (mode)", { mode: "offline", stripe_session_id: null }, null],
    ["an offline payment (event key)", { mode: "payment", stripe_event_id: "offline:testing_request:t1" }, null],
    ["a payment tied to an application", { application_id: "app-1" }, null],
    ["a payment whose form is linked to an invoice", { payment_submission_id: "sub-1" }, { linked_record_type: "invoices", linked_record_id: "inv-9" }],
    ["a payment whose form is linked to an application", { payment_submission_id: "sub-1" }, { linked_record_type: "applications", linked_record_id: "app-9" }],
    ["a payment whose form is linked to an exam request", { payment_submission_id: "sub-1" }, { linked_record_type: "testing_requests", linked_record_id: "t-9" }],
  ])("never uses %s, even when one unpaid invoice matches", async (_label, extra, submission) => {
    const c = client((t) => {
      if (t === "payments") return { data: { ...PAYMENT, ...extra } };
      if (t === "payment_submissions") return { data: submission };
      if (t === "invoices") return { data: ONE_MATCH };
      return { data: null };
    });
    expect(await paymentReconciliationRule(c.client, INPUT)).toBeNull();
  });

  it("leaves the payment alone when its attached form cannot be read", async () => {
    const c = client((t) => {
      if (t === "payments") return { data: { ...PAYMENT, payment_submission_id: "sub-1" } };
      if (t === "payment_submissions") return { error: { message: "boom" } };
      if (t === "invoices") return { data: ONE_MATCH };
      return { data: null };
    });
    expect(await paymentReconciliationRule(c.client, INPUT)).toBeNull();
  });

  it("still reconciles a Stripe payment whose form is not linked to any record", async () => {
    const c = client((t) => {
      if (t === "payments") return { data: { ...PAYMENT, mode: "payment", stripe_event_id: "evt_1", payment_submission_id: "sub-1" } };
      if (t === "payment_submissions") return { data: { linked_record_type: null, linked_record_id: null } };
      if (t === "invoices") return { data: ONE_MATCH };
      return { data: null };
    });
    const r = await paymentReconciliationRule(c.client, INPUT);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.args).toMatchObject({ invoiceId: "inv-1" });
  });

  // "Linked" is not "settled": the webhook records the payment, then marks the
  // linked record paid — and that second write can fail or match nothing.
  describe("a payment whose linked record is still unpaid", () => {
    const LINKED = { ...PAYMENT, mode: "payment", stripe_event_id: "evt_1", payment_submission_id: "sub-1" };
    const world = (type: string, record: unknown) =>
      client((t) => {
        if (t === "payments") return { data: LINKED };
        if (t === "payment_submissions") return { data: { linked_record_type: type, linked_record_id: "rec-1" } };
        if (t === type) return { data: record };
        return { data: null };
      });

    it("heals its own unpaid invoice (same amount) with mark_invoice_paid", async () => {
      const c = world("invoices", { id: "rec-1", member_id: "m1", status: "unpaid", invoice_number: "INV-7", amount_cents: 15000 });
      const r = await paymentReconciliationRule(c.client, INPUT);
      expect(r?.tier).toBe("auto");
      expect(r?.action).toEqual({ handler: "mark_invoice_paid", args: { invoiceId: "rec-1", memberId: "m1", stripeSessionId: "cs_123" } });
      expect(String(r?.summary)).toContain("INV-7");
      // The linked invoice was read within the paying member's rows only.
      const read = c.callsFor("invoices", "select")[0];
      expect(read.filters).toEqual([{ col: "id", val: "rec-1" }, { col: "member_id", val: "m1" }]);
    });

    it("escalates when its linked invoice is unpaid for a different amount", async () => {
      const c = world("invoices", { id: "rec-1", member_id: "m1", status: "unpaid", invoice_number: "INV-7", amount_cents: 20000 });
      const r = await paymentReconciliationRule(c.client, INPUT);
      expect(r?.tier).toBe("escalate");
      expect(r?.action).toBeUndefined();
      expect(r?.anomalies).toEqual(["linked_record_unpaid"]);
    });

    it.each([
      ["an exam request still awaiting payment", "testing_requests", { id: "rec-1", member_id: "m1", status: "awaiting_payment", payment_status: "unpaid" }, "awaiting_payment"],
      ["an exam request cancelled before the payment landed", "testing_requests", { id: "rec-1", member_id: "m1", status: "cancelled", payment_status: "unpaid" }, "cancelled"],
      ["a reciprocity request", "reciprocity_requests", { id: "rec-1", member_id: "m1", status: "pending", payment_status: "unpaid" }, "reciprocity request"],
    ])("escalates %s with no action", async (_label, type, record, expected) => {
      const r = await paymentReconciliationRule(world(type, record).client, INPUT);
      expect(r?.decisive).toBe(true);
      expect(r?.tier).toBe("escalate");
      expect(r?.action).toBeUndefined();
      expect(r?.anomalies).toEqual(["linked_record_unpaid"]);
      expect(String(r?.summary)).toContain(expected);
      expect(String(r?.summary)).toContain("rec-1");
    });

    it.each([
      ["a paid invoice", "invoices", { id: "rec-1", member_id: "m1", status: "paid", amount_cents: 15000 }],
      ["a refunded invoice", "invoices", { id: "rec-1", member_id: "m1", status: "refunded", amount_cents: 15000 }],
      ["a paid exam request", "testing_requests", { id: "rec-1", member_id: "m1", status: "paid", payment_status: "paid" }],
      ["an exam request staff already moved on", "testing_requests", { id: "rec-1", member_id: "m1", status: "processing", payment_status: "unpaid" }],
      ["a reciprocity request with no fee owed", "reciprocity_requests", { id: "rec-1", member_id: "m1", status: "pending", payment_status: "none" }],
      ["another member's record", "invoices", { id: "rec-1", member_id: "m2", status: "unpaid", amount_cents: 15000 }],
      ["a record that no longer exists", "testing_requests", null],
      ["an application (no paid flag of its own)", "applications", { id: "rec-1", member_id: "m1", status: "submitted" }],
    ])("leaves %s alone", async (_label, type, record) => {
      expect(await paymentReconciliationRule(world(type, record).client, INPUT)).toBeNull();
    });

    it("leaves the payment alone when the linked record cannot be read", async () => {
      const c = client((t) => {
        if (t === "payments") return { data: LINKED };
        if (t === "payment_submissions") return { data: { linked_record_type: "testing_requests", linked_record_id: "rec-1" } };
        if (t === "testing_requests") return { error: { message: "boom" } };
        return { data: null };
      });
      expect(await paymentReconciliationRule(c.client, INPUT)).toBeNull();
    });

    it("paymentAlreadyTied lets the sweep dispatch it; unsettledLinkedRecord names the record", async () => {
      const unpaid = world("invoices", { id: "rec-1", member_id: "m1", status: "unpaid", invoice_number: "INV-7", amount_cents: 15000 });
      expect(await paymentAlreadyTied(unpaid.client, LINKED)).toBe(false);
      expect(await unsettledLinkedRecord(unpaid.client, LINKED)).toMatchObject({ type: "invoices", id: "rec-1", label: "INV-7" });
      const paid = world("invoices", { id: "rec-1", member_id: "m1", status: "paid", amount_cents: 15000 });
      expect(await paymentAlreadyTied(paid.client, LINKED)).toBe(true);
      expect(await unsettledLinkedRecord(paid.client, LINKED)).toBeNull();
    });
  });
});

// ── certificate_issuance rule ─────────────────────────────────────────────────
describe("certificateIssuanceRule", () => {
  const INPUT = { workflow: "certificate_issuance", entityType: "application", entityId: "app-1" };
  const RENEWAL_APP = { id: "app-1", member_id: "m1", app_type: "renewal", status: "approved", cert_type: "CAC" };
  // cert_schedules: CAC renews every 24 months, CCS every 36. CADAC has no row.
  const CYCLE = 24;
  const SCHEDULES = [
    { credential_type: "CAC", renewal_cycle_months: CYCLE },
    { credential_type: "CCS", renewal_cycle_months: 36 },
  ];
  const ruleClient = (map: (t: string, op: Op) => QueryResult, schedules: unknown = SCHEDULES): FakeClient =>
    client((t, op) => (t === "cert_schedules" ? { data: schedules } : map(t, op)));

  it("returns null for missing / non-approved / out-of-scope applications", async () => {
    expect(await certificateIssuanceRule(client(() => ({ data: null })).client, INPUT)).toBeNull();
    expect(
      await certificateIssuanceRule(
        client((t) => (t === "applications" ? { data: { ...RENEWAL_APP, status: "under_review" } } : { data: null })).client,
        INPUT,
      ),
    ).toBeNull();
    expect(
      await certificateIssuanceRule(
        client((t) => (t === "applications" ? { data: { ...RENEWAL_APP, app_type: "name_change" } } : { data: null })).client,
        INPUT,
      ),
    ).toBeNull();
  });

  it("escalates an approved-but-unpaid renewal (M3 paid-guard)", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [] }; // no paid invoices at all
      if (t === "payments") return { data: null }; // no payment for the app
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("approved_unpaid");
    expect(String(r?.summary)).toContain("unpaid");
  });

  it("a paid invoice that doesn't mention renewal does not satisfy the guard", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [{ id: "inv-9", description: "Exam fee" }] };
      if (t === "payments") return { data: null };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("approved_unpaid");
  });

  it("auto-extends the active cert for a renewal paid via invoice", async () => {
    const exp = daysAhead(30);
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices")
        return { data: [{ id: "inv-1", description: "Biennial certification renewal — CAC", paid_at: `${daysAgo(3)}T12:00:00Z` }] };
      if (t === "certifications")
        return { data: [{ id: "c-1", member_id: "m1", status: "active", cert_type: "CAC", expiration_date: exp }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.handler).toBe("extend_certification");
    expect(r?.action?.args).toMatchObject({ certId: "c-1", memberId: "m1", applicationId: RENEWAL_APP.id, targetExpiration: renewalTargetExpiration(exp, CYCLE), cycleMonths: CYCLE });
    expect(String(r?.summary)).toContain("24-month");
  });

  it("auto-extends for a renewal paid via a completed payment on the application", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [] };
      if (t === "payments") return { data: { id: "pay-7", created_at: `${daysAgo(2)}T12:00:00Z` } };
      if (t === "certifications")
        return { data: [{ id: "c-1", member_id: "m1", status: "active", cert_type: "CAC", expiration_date: daysAhead(10) }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.handler).toBe("extend_certification");
  });

  // ── The cycle comes from cert_schedules, never a hard-coded two years ──
  it("extends by the credential's own cert_schedules cycle (36 months for CCS)", async () => {
    const exp = daysAhead(30);
    const c = ruleClient((t) => {
      if (t === "applications") return { data: { ...RENEWAL_APP, cert_type: "CCS" } };
      if (t === "invoices") return { data: [{ id: "inv-1", description: "CCS renewal", paid_at: `${daysAgo(3)}T12:00:00Z` }] };
      if (t === "certifications") return { data: [{ id: "c-2", member_id: "m1", status: "active", cert_type: "CCS", expiration_date: exp }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("auto");
    expect(r?.action?.args).toMatchObject({ certId: "c-2", targetExpiration: renewalTargetExpiration(exp, 36), cycleMonths: 36 });
    expect(r?.action?.args?.targetExpiration).not.toBe(renewalTargetExpiration(exp, 24));
  });

  it.each([
    ["no row for the credential", [{ credential_type: "CCS", renewal_cycle_months: 36 }]],
    ["an empty cert_schedules table", []],
    ["an unreadable cert_schedules table", null],
    ["a row with no usable cycle", [{ credential_type: "CAC", renewal_cycle_months: 0 }]],
  ])("escalates instead of guessing a cycle: %s", async (_n, schedules) => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      return { data: null };
    }, schedules);
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("no_renewal_schedule");
    expect(String(r?.summary)).toContain("Cert Schedules");
  });

  // ── Never a second extension after staff approved the renewal by hand ──
  it("escalates when a renewal_approved audit entry set the current expiration", async () => {
    // Staff approved on the Renewals page: expiration moved one cycle out.
    const renewedTo = daysAhead(30 + 730);
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [{ ...CAC, expiration_date: renewedTo }] };
      if (t === "admin_audit_log")
        return { data: [{ target_id: "c-1", created_at: `${daysAgo(1)}T15:00:00Z`, details: { new_expiration: renewedTo } }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("renewal_already_approved");
    const lookup = c.callsFor("admin_audit_log", "select")[0];
    expect(lookup.filters).toEqual([{ col: "action", val: "renewal_approved" }, { col: "target_id", val: "c-1" }]);
  });

  it("escalates when staff approved a renewal inside the current term (expiration edited since)", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      // Paid inside the term, so only the audit entry stops a second extension.
      if (t === "invoices") return { data: [{ ...PAID_INV, paid_at: `${daysAgo(2)}T12:00:00Z` }] };
      if (t === "certifications") return { data: [{ ...CAC, expiration_date: daysAhead(700) }] };
      if (t === "admin_audit_log")
        return { data: [{ target_id: "c-1", created_at: `${daysAgo(1)}T15:00:00Z`, details: { new_expiration: daysAhead(720) } }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("renewal_already_approved");
  });

  it("an approval from an EARLIER term does not block this term's renewal", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      if (t === "admin_audit_log")
        return { data: [{ target_id: "c-1", created_at: `${daysAgo(800)}T15:00:00Z`, details: { new_expiration: daysAgo(70) } }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("auto");
  });

  it("escalates when the certification already points at this application", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [{ ...CAC, source_application_id: "app-1" }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("renewal_already_approved");
  });

  it("escalates when the renewal history cannot be read", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      if (t === "admin_audit_log") return { error: { message: "timeout" } };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("renewal_history_unreadable");
  });

  // ── Monday-readiness guards (certissue-2) ──
  const PAID_INV = { id: "inv-1", description: "Biennial certification renewal — CAC", paid_at: `${daysAgo(3)}T12:00:00Z` };
  const CAC = { id: "c-1", member_id: "m1", status: "active", cert_type: "CAC", expiration_date: daysAhead(30) };

  it("never touches the credential of a deactivated account", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "profiles") return { data: { id: "m1", account_status: "deactivated" } };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("account_deactivated");
  });

  it("a paid digital 'initial' packet is escalated, never extended", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: { ...RENEWAL_APP, app_type: "initial" } };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(c.callsFor("certifications")).toHaveLength(0);
  });

  it("a payment from before the current term cannot buy a second extension", async () => {
    // Already extended: expiration one cycle out, so the term began ~today; the
    // invoice was paid 40 days ago, i.e. for the previous term.
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [{ ...PAID_INV, paid_at: `${daysAgo(40)}T12:00:00Z` }] };
      if (t === "certifications") return { data: [{ ...CAC, expiration_date: daysAhead(730) }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("renewal_payment_not_for_this_term");
  });

  it("escalates when the application's credential is not one of the active certs", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: { ...RENEWAL_APP, cert_type: "CCS" } };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [CAC] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("ambiguous_certification");
  });

  it("with two active credentials, a renewal invoice naming the other one does not count", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: { ...RENEWAL_APP, cert_type: "CCS" } };
      if (t === "invoices") return { data: [PAID_INV] }; // names CAC
      if (t === "certifications") return { data: [CAC, { ...CAC, id: "c-2", cert_type: "CCS" }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.anomalies).toContain("renewal_payment_not_for_this_term");
  });

  it("escalates when the certification has no expiration date", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [PAID_INV] };
      if (t === "certifications") return { data: [{ ...CAC, expiration_date: null }] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.anomalies).toContain("no_expiration_on_record");
  });

  it.each(["refunded", "partially_refunded", "disputed", "dispute_lost"])(
    "a reconciled (cs_) invoice whose payment is now %s is not proof of payment",
    async (status) => {
      const c = ruleClient((t) => {
        if (t === "applications") return { data: RENEWAL_APP };
        if (t === "invoices") return { data: [{ ...PAID_INV, stripe_payment_intent: "cs_abc" }] };
        // The fake cannot tell the two payments reads apart: the session
        // lookup sees this row; the application lookup also sees it but that
        // query filters on PAID statuses in the database, so emulate "none"
        // by giving it no created_at (unusable evidence).
        if (t === "payments") return { data: { id: "pay-1", status } };
        if (t === "certifications") return { data: [CAC] };
        return { data: null };
      });
      const r = await certificateIssuanceRule(c.client, INPUT);
      expect(r?.tier).toBe("escalate");
      expect(r?.action).toBeUndefined();
    },
  );

  it("currentTermStart is the expiration minus the credential's cycle", () => {
    expect(currentTermStart("2028-06-11", 24)).toBe(Date.parse("2026-06-11"));
    expect(currentTermStart("2028-06-11", 36)).toBe(Date.parse("2025-06-11"));
    expect(currentTermStart("2028-06-11T00:00:00Z", 12)).toBe(Date.parse("2027-06-11"));
    expect(currentTermStart(null, 24)).toBeNull();
    expect(currentTermStart("not a date", 24)).toBeNull();
  });

  it("renewalCycleMonths reads the cycle from cert_schedules and never defaults", () => {
    const rows = [
      { credential_type: "CAC", renewal_cycle_months: 24 },
      { credential_type: "CPRS", renewal_cycle_months: 12 },
      { credential_type: "BAD", renewal_cycle_months: 0 },
    ] as never[];
    expect(renewalCycleMonths(rows, "cac")).toBe(24);
    expect(renewalCycleMonths(rows, " CPRS ")).toBe(12);
    expect(renewalCycleMonths(rows, "BAD")).toBeNull();
    expect(renewalCycleMonths(rows, "CADAC")).toBeNull();
    expect(renewalCycleMonths(rows, null)).toBeNull();
    expect(renewalCycleMonths([], "CAC")).toBeNull();
  });

  it("escalates a paid renewal when the member has no active cert to extend", async () => {
    const c = ruleClient((t) => {
      if (t === "applications") return { data: RENEWAL_APP };
      if (t === "invoices") return { data: [{ id: "inv-1", description: "renewal", paid_at: `${daysAgo(1)}T00:00:00Z` }] };
      if (t === "certifications") return { data: [] };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("no_active_certification");
  });

  it("escalates a PAID initial certification (cert number is a human ceremony)", async () => {
    const c = ruleClient((t) => {
      if (t === "applications")
        return { data: { ...RENEWAL_APP, app_type: "initial_certification", cert_type: "CADAC" } };
      if (t === "invoices") return { data: [] };
      if (t === "payments") return { data: { id: "pay-1" } };
      return { data: null };
    });
    const r = await certificateIssuanceRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(String(r?.summary)).toContain("cert number");
    // No certifications row is ever created/queried for an initial issuance.
    expect(c.callsFor("certifications")).toHaveLength(0);
  });

  it("renewalTargetExpiration adds the cycle to the later of today / current expiration", () => {
    const now = new Date("2026-06-11T18:00:00Z"); // June 11 in Arizona
    // future expiration → one cycle from the expiration
    expect(renewalTargetExpiration("2026-12-01", 24, now)).toBe("2028-12-01");
    expect(renewalTargetExpiration("2026-12-01", 12, now)).toBe("2027-12-01");
    expect(renewalTargetExpiration("2026-12-01", 36, now)).toBe("2029-12-01");
    // lapsed expiration → one cycle from today
    expect(renewalTargetExpiration("2020-01-01", 24, now)).toBe("2028-06-11");
    // missing expiration → one cycle from today
    expect(renewalTargetExpiration(null, 24, now)).toBe("2028-06-11");
  });
});

// ── reciprocity rule (permanent human gate) ───────────────────────────────────
describe("reciprocityRule", () => {
  const INPUT = { workflow: "reciprocity", entityType: "reciprocity_request", entityId: "rr-1" };

  it("always escalates with a useful summary and never stages an action", async () => {
    const c = client((t) =>
      t === "reciprocity_requests"
        ? {
            data: {
              id: "rr-1",
              member_id: "m1",
              direction: "out_of_az",
              credential: "CAC",
              destination: "Nevada",
              status: "pending",
              payment_status: "paid",
              fee_cents: 15000,
            },
          }
        : { data: null },
    );
    const r = await reciprocityRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(String(r?.summary)).toContain("out of Arizona");
    expect(String(r?.summary)).toContain("CAC");
    expect(String(r?.summary)).toContain("Nevada");
    expect(String(r?.summary)).toContain("$150 fee paid");
  });

  it("escalates (never automates) even when the request is missing or unpaid", async () => {
    const missing = await reciprocityRule(client(() => ({ data: null })).client, INPUT);
    expect(missing?.decisive).toBe(true);
    expect(missing?.tier).toBe("escalate");
    expect(missing?.action).toBeUndefined();
    expect(missing?.anomalies).toContain("not_found");

    const unpaid = await reciprocityRule(
      client((t) =>
        t === "reciprocity_requests"
          ? { data: { id: "rr-1", direction: "into_az", credential: "CADAC", destination: "Arizona", status: "pending", payment_status: "unpaid", fee_cents: 15000 } }
          : { data: null },
      ).client,
      INPUT,
    );
    expect(unpaid?.tier).toBe("escalate");
    expect(String(unpaid?.summary)).toContain("not paid");
  });
});

// ── refund_void rule (permanent human gate) ───────────────────────────────────
describe("refundVoidRule", () => {
  const INPUT = { workflow: "refund_void", entityType: "invoice", entityId: "inv-1" };

  it("always escalates with the invoice status/amount and never stages an action", async () => {
    const c = client((t) =>
      t === "invoices"
        ? { data: { id: "inv-1", member_id: "m1", invoice_number: "INV-2026-0007", status: "paid", amount_cents: 15000, paid_at: `${daysAgo(3)}T12:00:00Z` } }
        : { data: null },
    );
    const r = await refundVoidRule(c.client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(String(r?.summary)).toContain("INV-2026-0007");
    expect(String(r?.summary)).toContain("$150");
    expect(String(r?.summary)).toContain("status paid");
  });

  it("escalates even for a missing invoice (no automated refund path exists)", async () => {
    const r = await refundVoidRule(client(() => ({ data: null })).client, INPUT);
    expect(r?.decisive).toBe(true);
    expect(r?.tier).toBe("escalate");
    expect(r?.action).toBeUndefined();
    expect(r?.anomalies).toContain("not_found");
  });
});

// ── mark_invoice_paid executor ────────────────────────────────────────────────
describe("mark_invoice_paid executor", () => {
  it("rejects missing id and unknown invoice", async () => {
    expect((await REGISTRY.mark_invoice_paid(client(() => ({ data: null })).client, {})).error).toBe("missing_invoice_id");
    const res = await REGISTRY.mark_invoice_paid(client(() => ({ data: null })).client, { invoiceId: "inv-x" });
    expect(res).toMatchObject({ ok: false, error: "not_found" });
  });

  it("marks an unpaid invoice paid and stamps the session id when empty", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select")
        return { data: { id: "inv-1", status: "unpaid", paid_at: null, stripe_payment_intent: null } };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", memberId: "m1", stripeSessionId: "cs_123" });
    expect(res.ok).toBe(true);
    const upd = c.callsFor("invoices", "update")[0];
    expect(upd.payload).toMatchObject({ status: "paid", stripe_payment_intent: "cs_123" });
    expect((upd.payload as { paid_at?: string }).paid_at).toBeTruthy();
    // race guard: the update is conditioned on status still being unpaid
    expect(upd.filters).toContainEqual({ col: "status", val: "unpaid" });
  });

  it("does not overwrite an existing stripe_payment_intent", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select")
        return { data: { id: "inv-1", status: "unpaid", paid_at: null, stripe_payment_intent: "pi_original" } };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1", stripeSessionId: "cs_new" });
    expect(res.ok).toBe(true);
    const patch = c.callsFor("invoices", "update")[0].payload as Record<string, unknown>;
    expect("stripe_payment_intent" in patch).toBe(false);
  });

  it("is idempotent: an already-paid invoice is an ok no-op", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: { id: "inv-1", status: "paid" } };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(res.ok).toBe(true);
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("refuses a refunded invoice (state_moved)", async () => {
    const c = client((t, op) => {
      if (t === "invoices" && op === "select") return { data: { id: "inv-1", status: "refunded" } };
      return { data: null };
    });
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-1" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(c.callsFor("invoices", "update")).toHaveLength(0);
  });
});

// ── extend_certification executor ─────────────────────────────────────────────
describe("extend_certification executor", () => {
  it("rejects bad args (missing/garbled/absurd target)", async () => {
    const c = () => client(() => ({ data: null })).client;
    expect((await REGISTRY.extend_certification(c(), { certId: "c-1" })).error).toBe("bad_args");
    expect((await REGISTRY.extend_certification(c(), { certId: "c-1", targetExpiration: "soon" })).error).toBe("bad_args");
    expect((await REGISTRY.extend_certification(c(), { certId: "c-1", targetExpiration: "2099-01-01" })).error).toBe("bad_args");
    expect((await REGISTRY.extend_certification(c(), { targetExpiration: daysAhead(30) })).error).toBe("bad_args");
  });

  it("returns not_found for an unknown cert", async () => {
    const res = await REGISTRY.extend_certification(client(() => ({ data: null })).client, { certId: "c-x", targetExpiration: daysAhead(365) });
    expect(res).toMatchObject({ ok: false, error: "not_found" });
  });

  it("extends an active cert to the staged target", async () => {
    const target = daysAhead(730);
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", status: "active", expiration_date: daysAhead(20) } };
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", memberId: "m1", targetExpiration: target });
    expect(res.ok).toBe(true);
    expect(res.after).toMatchObject({ id: "c-1", expirationDate: target });
    const upd = c.callsFor("certifications", "update")[0];
    expect(upd.payload).toMatchObject({ expiration_date: target });
    expect(upd.filters).toContainEqual({ col: "status", val: "active" });
  });

  it("after extending, links the renewal application and writes a renewal_approved audit entry", async () => {
    const target = daysAhead(730);
    const previous = daysAhead(20);
    let reads = 0;
    const c = client((t, op) => {
      if (t === "certifications" && op === "select") {
        // 1st read = the certification; 2nd = its current application link.
        return reads++ === 0
          ? { data: { id: "c-1", member_id: "m1", status: "active", expiration_date: previous, cert_type: "CAC", cert_number: "AZ-100" } }
          : { data: { source_application_id: "app-old" } };
      }
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, {
      certId: "c-1", memberId: "m1", applicationId: "app-1", targetExpiration: target, cycleMonths: 24,
    });
    expect(res.ok).toBe(true);
    expect(res.after).toMatchObject({ expirationDate: target, applicationLinked: true, auditRecorded: true });

    const updates = c.callsFor("certifications", "update");
    expect(updates).toHaveLength(2);
    expect(updates[1].payload).toEqual({ source_application_id: "app-1" });
    expect(updates[1].filters).toContainEqual({ col: "id", val: "c-1" });

    const audits = c.callsFor("admin_audit_log", "insert");
    expect(audits).toHaveLength(1);
    // Same action, target and details keys the staff "Approve renewal" action writes.
    expect(audits[0].payload).toMatchObject({
      admin_id: null,
      action: "renewal_approved",
      target_table: "certifications",
      target_id: "c-1",
      details: {
        member_id: "m1",
        cert_type: "CAC",
        cert_number: "AZ-100",
        previous_expiration: previous,
        new_expiration: target,
        cycle_months: 24,
        previous_status: "active",
        late: false,
        fee_ref: null,
        fee_amount_cents: null,
        fee_paid_on: null,
        renewal_application_id: "app-1",
        previous_source_application_id: "app-old",
        override_unpaid: false,
        override_reason: null,
      },
    });
  });

  it("a later manual approval reads the automated entry as the same cycle (duplicate)", async () => {
    const target = daysAhead(730);
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", member_id: "m1", status: "active", expiration_date: daysAhead(20), cert_type: "CAC" } };
      return { data: null };
    });
    await REGISTRY.extend_certification(c.client, { certId: "c-1", memberId: "m1", applicationId: "app-1", targetExpiration: target, cycleMonths: 24 });
    const row = c.callsFor("admin_audit_log", "insert")[0].payload as { target_id: string; details: unknown };
    const prior = priorApprovalsFromAudit([{ target_id: row.target_id, created_at: new Date().toISOString(), details: row.details }]);
    const decision = decideRenewal({
      cert: { id: "c-1", member_id: "m1", cert_type: "CAC", status: "active", expiration_date: target },
      schedules: [{ credential_type: "CAC", renewal_cycle_months: 24 }] as never,
      payments: [],
      invoices: [],
      applications: [],
      priorApprovals: prior,
      overrideUnpaid: false,
      overrideReason: null,
    });
    expect(decision).toMatchObject({ ok: false, error: "already_renewed" });
  });

  it("without an application id it still audits but links nothing", async () => {
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", member_id: "m1", status: "active", expiration_date: daysAhead(20) } };
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", targetExpiration: daysAhead(730) });
    expect(res.after).toMatchObject({ applicationLinked: false, auditRecorded: true });
    expect(c.callsFor("certifications", "update")).toHaveLength(1);
    expect(c.callsFor("certifications", "select")).toHaveLength(1);
    expect((c.callsFor("admin_audit_log", "insert")[0].payload as { details: Record<string, unknown> }).details)
      .toMatchObject({ renewal_application_id: null, member_id: "m1" });
  });

  it("skips the link when the column does not exist (migration 049 not applied) and still succeeds", async () => {
    let reads = 0;
    const c = client((t, op) => {
      if (t === "certifications" && op === "select") {
        return reads++ === 0
          ? { data: { id: "c-1", member_id: "m1", status: "active", expiration_date: daysAhead(20) } }
          : { data: null, error: { code: "42703", message: "column certifications.source_application_id does not exist" } };
      }
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", applicationId: "app-1", targetExpiration: daysAhead(730) });
    expect(res.ok).toBe(true);
    expect(res.after).toMatchObject({ applicationLinked: false, auditRecorded: true });
    expect(c.callsFor("certifications", "update")).toHaveLength(1);
  });

  it("still reports the extension as done when the audit entry cannot be written", async () => {
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", member_id: "m1", status: "active", expiration_date: daysAhead(20) } };
      if (t === "admin_audit_log") return { data: null, error: { message: "insert failed" } };
      return { data: null };
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", targetExpiration: daysAhead(730) });
    spy.mockRestore();
    expect(res.ok).toBe(true);
    expect(res.after).toMatchObject({ auditRecorded: false });
  });

  it("is idempotent: an expiration already at/past the target is an ok no-op", async () => {
    const target = daysAhead(365);
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", status: "active", expiration_date: daysAhead(730) } };
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", targetExpiration: target });
    expect(res.ok).toBe(true);
    expect(c.callsFor("certifications", "update")).toHaveLength(0);
    expect(c.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("refuses a cert that is no longer active (state_moved)", async () => {
    const c = client((t, op) => {
      if (t === "certifications" && op === "select")
        return { data: { id: "c-1", status: "suspended", expiration_date: daysAhead(20) } };
      return { data: null };
    });
    const res = await REGISTRY.extend_certification(c.client, { certId: "c-1", targetExpiration: daysAhead(365) });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(c.callsFor("certifications", "update")).toHaveLength(0);
  });
});

// ── sweeps ────────────────────────────────────────────────────────────────────
describe("batch-3 sweeps", () => {
  beforeEach(() => dispatchMock.mockClear());

  it("sweepPaymentReconciliation dispatches payments with a matching unpaid invoice", async () => {
    active = client((t) => {
      if (t === "payments") return { data: [{ id: "p1", member_id: "m1", status: "paid", amount_cents: 15000 }] };
      if (t === "invoices") return { data: [{ member_id: "m1", amount_cents: 15000 }] }; // pre-filter match
      if (t === "automation_runs") return { data: null };
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 1, dispatched: 1 });
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "payment_reconciliation", entityType: "payment", entityId: "p1", memberId: "m1" }),
    );
  });

  it("sweepPaymentReconciliation skips memberless payments and ones with no invoice match", async () => {
    active = client((t) => {
      if (t === "payments")
        return { data: [{ id: "p1", member_id: null, status: "paid", amount_cents: 15000 }, { id: "p2", member_id: "m2", status: "paid", amount_cents: 9900 }] };
      if (t === "invoices") return { data: null }; // no matching unpaid invoice
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 2, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("sweepPaymentReconciliation never dispatches offline or already-linked payments", async () => {
    active = client((t) => {
      if (t === "payments")
        return {
          data: [
            { id: "p1", member_id: "m1", status: "paid", amount_cents: 15000, mode: "offline", stripe_event_id: "offline:invoice:i9" },
            { id: "p2", member_id: "m1", status: "paid", amount_cents: 15000, mode: "payment", stripe_event_id: "offline:application:a1" },
            { id: "p3", member_id: "m1", status: "paid", amount_cents: 15000, application_id: "a1" },
            { id: "p4", member_id: "m1", status: "paid", amount_cents: 15000, payment_submission_id: "sub-1" },
          ],
        };
      if (t === "payment_submissions") return { data: { linked_record_type: "testing_requests", linked_record_id: "t1" } };
      if (t === "invoices") return { data: { id: "inv-1" } }; // a same-amount unpaid invoice exists
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 4, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("sweepPaymentReconciliation dedups payments that already have a run", async () => {
    active = client((t) => {
      if (t === "payments") return { data: [{ id: "p1", member_id: "m1", status: "paid", amount_cents: 15000 }] };
      if (t === "invoices") return { data: { id: "inv-1" } };
      // Batched dedup query returns the entity_ids that already have a run.
      if (t === "automation_runs") return { data: [{ entity_id: "p1" }] }; // already processed
      return { data: null };
    });
    expect(await sweepPaymentReconciliation(active.client)).toEqual({ scanned: 1, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("sweepCertificateIssuance dispatches approved initial/renewal applications", async () => {
    active = client((t) => {
      if (t === "applications")
        return { data: [{ id: "a1", member_id: "m1", app_type: "renewal" }, { id: "a2", member_id: null, app_type: "initial_certification" }] };
      if (t === "automation_runs") return { data: null };
      return { data: null };
    });
    expect(await sweepCertificateIssuance(active.client)).toEqual({ scanned: 2, dispatched: 1 });
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "certificate_issuance", entityType: "application", entityId: "a1", memberId: "m1" }),
    );
  });

  it("sweepCertificateIssuance skips applications a certification already points at", async () => {
    active = client((t) => {
      if (t === "applications")
        return { data: [{ id: "a1", member_id: "m1", app_type: "renewal" }, { id: "a3", member_id: "m3", app_type: "initial" }] };
      // Staff approved a1's renewal on the Renewals page (source_application_id).
      if (t === "certifications") return { data: [{ source_application_id: "a1" }] };
      return { data: null };
    });
    expect(await sweepCertificateIssuance(active.client)).toEqual({ scanned: 2, dispatched: 1 });
    expect(dispatchMock).toHaveBeenCalledTimes(1);
    expect(dispatchMock).toHaveBeenCalledWith(expect.objectContaining({ entityId: "a3" }));
    expect(active.callsFor("certifications", "select")[0].filters).toContainEqual({ col: "source_application_id", val: ["a1", "a3"] });
  });

  it("sweepCertificateIssuance dedups applications that already have a run", async () => {
    active = client((t) => {
      if (t === "applications") return { data: [{ id: "a1", member_id: "m1", app_type: "renewal" }] };
      if (t === "automation_runs") return { data: [{ entity_id: "a1" }] };
      return { data: null };
    });
    expect(await sweepCertificateIssuance(active.client)).toEqual({ scanned: 1, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("sweepReciprocity dispatches pending requests and dedups processed ones", async () => {
    active = client((t) => {
      if (t === "reciprocity_requests") return { data: [{ id: "rr-1", member_id: "m1", status: "pending" }] };
      if (t === "automation_runs") return { data: null };
      return { data: null };
    });
    expect(await sweepReciprocity(active.client)).toEqual({ scanned: 1, dispatched: 1 });
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "reciprocity", entityType: "reciprocity_request", entityId: "rr-1", memberId: "m1" }),
    );

    dispatchMock.mockClear();
    active = client((t) => {
      if (t === "reciprocity_requests") return { data: [{ id: "rr-1", member_id: "m1", status: "pending" }] };
      if (t === "automation_runs") return { data: [{ entity_id: "rr-1" }] };
      return { data: null };
    });
    expect(await sweepReciprocity(active.client)).toEqual({ scanned: 1, dispatched: 0 });
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("runAutomationSweep gates the batch-3 scans on their enabled flags (refund_void has none)", async () => {
    active = client((t) => {
      if (t === "automation_global") return { data: { paused: false } };
      if (t === "automation_config") return { data: { enabled: false, auto_threshold: null, propose_threshold: null } };
      return { data: null };
    });
    const out = await runAutomationSweep();
    for (const wf of ["payment_reconciliation", "certificate_issuance", "reciprocity"]) {
      expect(out[wf]).toEqual({ skipped: "disabled" });
    }
    expect(out.refund_void).toBeUndefined(); // ad hoc only — never swept
    expect(dispatchMock).not.toHaveBeenCalled();
  });
});
