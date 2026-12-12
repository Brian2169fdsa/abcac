import { describe, expect, it } from "vitest";
import {
  availableRenewalFees,
  decideRenewal,
  priorApprovalsFromAudit,
  type PriorApproval,
  type RenewalCert,
  type RenewalInvoiceRow,
  type RenewalPaymentRow,
} from "@/app/(admin)/admin/renewals/renewal-approval";
import type { CertSchedule } from "@/lib/schedules";

// Noon in Arizona on 2026-06-11.
const NOW = new Date("2026-06-11T19:00:00Z");
const RENEWAL_SLUG = "certification-renewal-2-year-credential-renewal-fee";

const schedule = (credential_type: string, renewal_cycle_months: number): CertSchedule => ({
  credential_type,
  renewal_cycle_months,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  grace_period_days: 0,
});
const SCHEDULES = [schedule("CAC", 24), schedule("CPRS", 12)];

const cert = (over: Partial<RenewalCert> = {}): RenewalCert => ({
  id: "c1", member_id: "m1", cert_type: "CAC", cert_number: "1042", status: "active", expiration_date: "2026-07-31", ...over,
});
const payment = (over: Partial<RenewalPaymentRow> = {}): RenewalPaymentRow => ({
  id: "p1", member_id: "m1", slug: RENEWAL_SLUG, product_name: "Certification Renewal", amount_cents: 15000, status: "paid", created_at: "2026-06-01T18:00:00Z", ...over,
});
const invoice = (over: Partial<RenewalInvoiceRow> = {}): RenewalInvoiceRow => ({
  id: "i1", member_id: "m1", invoice_number: "INV-7", description: "CAC renewal fee", amount_cents: 15000, status: "paid", paid_at: "2026-06-02T18:00:00Z", created_at: "2026-05-01T18:00:00Z", ...over,
});

const decide = (over: Partial<Parameters<typeof decideRenewal>[0]> = {}) =>
  decideRenewal({ cert: cert(), schedules: SCHEDULES, payments: [payment()], invoices: [], applications: [], priorApprovals: [], now: NOW, ...over });

describe("decideRenewal — the new expiration date", () => {
  it("adds the credential's own cycle from cert_schedules to the current expiration date", () => {
    expect(decide()).toMatchObject({ ok: true, previousExpiration: "2026-07-31", newExpiration: "2028-07-31", cycleMonths: 24, late: false });
    const cprs = decide({ cert: cert({ cert_type: "CPRS" }) });
    expect(cprs).toMatchObject({ ok: true, newExpiration: "2027-07-31", cycleMonths: 12 });
  });

  it("matches the schedule whatever the letter case, and clamps month ends", () => {
    expect(decide({ cert: cert({ cert_type: " cac ", expiration_date: "2026-08-31" }), schedules: [schedule("CAC", 6)] })).toMatchObject({ ok: true, newExpiration: "2027-02-28" });
  });

  it("an already-expired credential is renewed from today (Arizona), becomes late", () => {
    const res = decide({ cert: cert({ status: "expired", expiration_date: "2026-03-01" }), payments: [payment()] });
    expect(res).toMatchObject({ ok: true, previousExpiration: "2026-03-01", newExpiration: "2028-06-11", late: true });
  });

  it("the expiration day itself is not late, all day in Arizona", () => {
    // 11 pm on June 11 in Phoenix is already June 12 in UTC.
    const res = decide({ cert: cert({ expiration_date: "2026-06-11" }), now: new Date("2026-06-12T06:00:00Z") });
    expect(res).toMatchObject({ ok: true, newExpiration: "2028-06-11", late: false });
  });
});

describe("decideRenewal — refusals", () => {
  it("refuses a credential that is not active or expired", () => {
    expect(decide({ cert: cert({ status: "revoked" }) })).toMatchObject({ ok: false, error: "not_renewable" });
    expect(decide({ cert: cert({ status: null }) })).toMatchObject({ ok: false, error: "not_renewable" });
  });

  it("refuses when there is no expiration date", () => {
    expect(decide({ cert: cert({ expiration_date: null }) })).toMatchObject({ ok: false, error: "no_expiration" });
  });

  it("refuses when the credential type has no schedule — no built-in default cycle", () => {
    expect(decide({ cert: cert({ cert_type: "PRA" }) })).toMatchObject({ ok: false, error: "no_schedule" });
    expect(decide({ schedules: [schedule("CAC", 0)] })).toMatchObject({ ok: false, error: "no_schedule" });
    expect(decide({ schedules: [] })).toMatchObject({ ok: false, error: "no_schedule" });
  });

  it("refuses when no renewal fee is on file", () => {
    const res = decide({ payments: [] });
    expect(res).toMatchObject({ ok: false, error: "fee_unpaid" });
    expect((res as { message: string }).message).toMatch(/check or money order/);
  });

  it("the override needs the box ticked AND a real reason", () => {
    expect(decide({ payments: [], overrideUnpaid: true })).toMatchObject({ ok: false, error: "reason_required" });
    expect(decide({ payments: [], overrideUnpaid: true, overrideReason: "  ok  " })).toMatchObject({ ok: false, error: "reason_required" });
    expect(decide({ payments: [], overrideReason: "Board waived the fee for hardship" })).toMatchObject({ ok: false, error: "fee_unpaid" });
    expect(decide({ payments: [], overrideUnpaid: true, overrideReason: "x".repeat(1001) })).toMatchObject({ ok: false, error: "reason_required" });
    expect(decide({ payments: [], overrideUnpaid: true, overrideReason: " Board waived the fee for hardship " })).toMatchObject({
      ok: true, fee: null, overrideUnpaid: true, overrideReason: "Board waived the fee for hardship", newExpiration: "2028-07-31",
    });
  });

  it("when a fee is on file the override is not recorded", () => {
    expect(decide({ overrideUnpaid: true, overrideReason: "not needed at all" })).toMatchObject({ ok: true, overrideUnpaid: false, overrideReason: null, fee: { ref: "payment:p1" } });
  });

  it("refuses a second approval of the same cycle, even with the override", () => {
    const renewed = cert({ expiration_date: "2028-07-31" });
    const prior: PriorApproval[] = [{ certificationId: "c1", newExpiration: "2028-07-31", feeRef: "payment:p1", approvedAt: "2026-06-11T19:00:00Z" }];
    const res = decide({ cert: renewed, priorApprovals: prior, payments: [payment(), payment({ id: "p2" })], overrideUnpaid: true, overrideReason: "trying again anyway" });
    expect(res).toMatchObject({ ok: false, error: "already_renewed" });
    expect((res as { message: string }).message).toContain("2026-06-11");
  });

  it("allows the next cycle once the credential is back inside the renewal window, with a new fee", () => {
    const prior: PriorApproval[] = [{ certificationId: "c1", newExpiration: "2028-07-31", feeRef: "payment:p1", approvedAt: "2026-06-11T19:00:00Z" }];
    const later = new Date("2028-06-15T19:00:00Z");
    const renewed = cert({ expiration_date: "2028-07-31" });
    // The old fee was used and is from the earlier cycle: unpaid.
    expect(decide({ cert: renewed, priorApprovals: prior, now: later })).toMatchObject({ ok: false, error: "fee_unpaid" });
    expect(decide({ cert: renewed, priorApprovals: prior, now: later, payments: [payment(), payment({ id: "p2", created_at: "2028-06-01T18:00:00Z" })] })).toMatchObject({
      ok: true, newExpiration: "2030-07-31", fee: { ref: "payment:p2" },
    });
  });

  it("an approval of a different credential does not block this one", () => {
    const prior: PriorApproval[] = [{ certificationId: "other", newExpiration: "2026-07-31", feeRef: null, approvedAt: null }];
    expect(decide({ priorApprovals: prior })).toMatchObject({ ok: true });
  });
});

describe("availableRenewalFees — what counts as a paid renewal fee", () => {
  const fees = (over: Partial<Parameters<typeof availableRenewalFees>[0]> = {}) =>
    availableRenewalFees({ cert: cert(), cycleMonths: 24, payments: [], invoices: [], applications: [], priorApprovals: [], ...over });

  it("a paid renewal-product payment, net of a partial refund", () => {
    expect(fees({ payments: [payment({ status: "partially_refunded", refunded_cents: 5000 })] })).toEqual([
      { ref: "payment:p1", label: "Certification Renewal", amountCents: 10000, paidOn: "2026-06-01", applicationId: null },
    ]);
  });

  it("refunded, disputed and failed payments are not a fee", () => {
    for (const status of ["refunded", "disputed", "dispute_lost", "failed", "unpaid"]) {
      expect(fees({ payments: [payment({ status })] })).toEqual([]);
    }
  });

  it("a payment for some other product is not a renewal fee", () => {
    expect(fees({ payments: [payment({ slug: "testing-for-licensure-with-azbbhe" })] })).toEqual([]);
  });

  it("a check recorded on this member's renewal application counts, and names the application", () => {
    const applications = [{ id: "a1", member_id: "m1", app_type: "renewal", cert_type: "CAC", status: "under_review" }];
    const paid = payment({ slug: "offline-application-fee", application_id: "a1", stripe_event_id: "offline:application:a1" });
    expect(fees({ applications, payments: [paid] })).toMatchObject([{ ref: "payment:p1", applicationId: "a1" }]);
  });

  it("a fee paid on the counselor recertification packet (stored as CAC/CADAC/AADC) counts for each of the three", () => {
    // The portal's counselor packet is one form for three credentials (form-library.ts renewal:counselor).
    const applications = [{ id: "a1", member_id: "m1", app_type: "renewal", cert_type: "CAC/CADAC/AADC", status: "submitted" }];
    const paid = payment({ application_id: "a1" });
    for (const cert_type of ["CAC", "CADAC", "AADC"]) {
      expect(fees({ cert: cert({ cert_type }), applications, payments: [paid] })).toMatchObject([{ ref: "payment:p1", applicationId: "a1" }]);
    }
    // It still does not pay for a credential the packet does not name.
    expect(fees({ cert: cert({ cert_type: "CCS" }), applications, payments: [paid] })).toEqual([]);
  });

  it("a fee paid for a different credential is left out", () => {
    const applications = [{ id: "a2", member_id: "m1", app_type: "renewal", cert_type: "CCS", status: "approved" }];
    expect(fees({ applications, payments: [payment({ application_id: "a2" })] })).toEqual([]);
    expect(fees({ payments: [payment({ credential_level: "CCS" })] })).toEqual([]);
    expect(fees({ payments: [payment({ credential_level: "cac" })] })).toHaveLength(1);
  });

  it("another member's payment or invoice never counts", () => {
    expect(fees({ payments: [payment({ member_id: "m2" })], invoices: [invoice({ member_id: "m2" })] })).toEqual([]);
  });

  it("a paid invoice that says renewal counts; an unpaid one or another kind does not", () => {
    expect(fees({ invoices: [invoice()] })).toMatchObject([{ ref: "invoice:i1", amountCents: 15000, paidOn: "2026-06-02" }]);
    expect(fees({ invoices: [invoice({ status: "unpaid" })] })).toEqual([]);
    expect(fees({ invoices: [invoice({ description: "Wallet card reprint" })] })).toEqual([]);
  });

  it("an invoice settled by a recorded check is counted once, as the invoice", () => {
    const offline = payment({ id: "p9", slug: "invoice", stripe_event_id: "offline:invoice:i1" });
    expect(fees({ payments: [offline], invoices: [invoice()] }).map((f) => f.ref)).toEqual(["invoice:i1"]);
  });

  it("a fee from before the cycle being renewed does not count", () => {
    // Cycle for a 2026-07-31 expiration with 24 months starts 2024-07-31.
    expect(fees({ payments: [payment({ created_at: "2024-07-30T18:00:00Z" })] })).toEqual([]);
    expect(fees({ payments: [payment({ created_at: "2024-07-31T18:00:00Z" })] })).toHaveLength(1);
  });

  it("a fee an earlier approval used is not offered again; the oldest unused fee comes first", () => {
    const prior: PriorApproval[] = [{ certificationId: "c0", newExpiration: null, feeRef: "payment:p1", approvedAt: null }];
    const list = fees({ priorApprovals: prior, payments: [payment(), payment({ id: "p3", created_at: "2026-06-05T18:00:00Z" }), payment({ id: "p2", created_at: "2026-06-03T18:00:00Z" })] });
    expect(list.map((f) => f.ref)).toEqual(["payment:p2", "payment:p3"]);
  });
});

describe("priorApprovalsFromAudit", () => {
  it("reads approvals back from audit rows and tolerates odd details", () => {
    expect(
      priorApprovalsFromAudit([
        { target_id: "c1", created_at: "2026-06-11T19:00:00Z", details: { new_expiration: "2028-07-31", fee_ref: "invoice:i1" } },
        { target_id: "c2", created_at: null, details: null },
        { details: "nonsense" },
      ]),
    ).toEqual([
      { certificationId: "c1", newExpiration: "2028-07-31", feeRef: "invoice:i1", approvedAt: "2026-06-11T19:00:00Z" },
      { certificationId: "c2", newExpiration: null, feeRef: null, approvedAt: null },
      { certificationId: null, newExpiration: null, feeRef: null, approvedAt: null },
    ]);
  });
});
