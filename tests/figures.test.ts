import { describe, it, expect } from "vitest";
import {
  isActiveMember,
  isPendingApproval,
  countCredentialHolders,
  computeMemberFigures,
  isFabricatedPayment,
  countsTowardRevenue,
  computeRevenue,
  invoicesMarkedPaidCents,
  invoicesOutstandingCents,
  inMonth,
  inYear,
  monthKeyOf,
  FABRICATED_SESSION_PREFIX,
} from "@/lib/figures";

// ── Members ──────────────────────────────────────────────────────────────────

describe("isActiveMember (THE member definition)", () => {
  it("is true only for an approved account", () => {
    expect(isActiveMember({ account_status: "approved" })).toBe(true);
    expect(isActiveMember({ account_status: "pending" })).toBe(false);
    expect(isActiveMember({ account_status: "rejected" })).toBe(false);
  });

  it("tolerates casing and padding from the database", () => {
    expect(isActiveMember({ account_status: " Approved " })).toBe(true);
    expect(isActiveMember({ account_status: "APPROVED" })).toBe(true);
  });

  it("is false for a missing status rather than guessing", () => {
    expect(isActiveMember({ account_status: null })).toBe(false);
    expect(isActiveMember({})).toBe(false);
  });
});

describe("isPendingApproval", () => {
  it("requires both a pending status and a submission", () => {
    expect(isPendingApproval({ account_status: "pending", account_submitted_at: "2026-01-01" })).toBe(true);
    // Started onboarding but never submitted — not in anyone's queue.
    expect(isPendingApproval({ account_status: "pending", account_submitted_at: null })).toBe(false);
    expect(isPendingApproval({ account_status: "approved", account_submitted_at: "2026-01-01" })).toBe(false);
  });
});

describe("countCredentialHolders", () => {
  it("counts distinct members holding an active certification", () => {
    expect(
      countCredentialHolders([
        { member_id: "m1", status: "active" },
        { member_id: "m1", status: "active" }, // same member, deduped
        { member_id: "m2", status: "active" },
        { member_id: "m3", status: "expired" },
      ]),
    ).toBe(2);
  });

  it("ignores rows with no member", () => {
    expect(countCredentialHolders([{ member_id: null, status: "active" }])).toBe(0);
  });

  it("is zero for no certifications", () => {
    expect(countCredentialHolders([])).toBe(0);
  });
});

describe("computeMemberFigures", () => {
  const profiles = [
    { account_status: "approved" },
    { account_status: "approved" },
    { account_status: "pending", account_submitted_at: "2026-01-01" },
    { account_status: "pending", account_submitted_at: null },
    { account_status: "rejected" },
  ];

  it("separates the member count from the raw table size", () => {
    const f = computeMemberFigures({ profiles });
    expect(f.activeMembers).toBe(2);
    expect(f.totalProfiles).toBe(5);
    expect(f.pendingApproval).toBe(1);
  });

  it("keeps the credential figure distinct from the member figure", () => {
    // The two answer different questions and must never be swapped: a member
    // can be approved without holding a credential, and vice versa.
    const f = computeMemberFigures({
      profiles: [{ account_status: "approved" }],
      certs: [
        { member_id: "m1", status: "active" },
        { member_id: "m2", status: "active" },
      ],
    });
    expect(f.activeMembers).toBe(1);
    expect(f.credentialHolders).toBe(2);
  });

  it("reports zero credential holders when no certs are passed", () => {
    expect(computeMemberFigures({ profiles }).credentialHolders).toBe(0);
  });

  it("is all zeroes for an empty table", () => {
    expect(computeMemberFigures({ profiles: [] })).toEqual({
      activeMembers: 0,
      pendingApproval: 0,
      totalProfiles: 0,
      credentialHolders: 0,
    });
  });
});

// ── Revenue ──────────────────────────────────────────────────────────────────

describe("isFabricatedPayment", () => {
  it("recognises the seeded demo checkout sessions", () => {
    expect(isFabricatedPayment({ stripe_session_id: "cs_demo_abc123" })).toBe(true);
    expect(isFabricatedPayment({ stripe_session_id: `${FABRICATED_SESSION_PREFIX}x` })).toBe(true);
  });

  it("leaves real Stripe sessions alone", () => {
    expect(isFabricatedPayment({ stripe_session_id: "cs_live_abc123" })).toBe(false);
    expect(isFabricatedPayment({ stripe_session_id: "cs_test_abc123" })).toBe(false);
    expect(isFabricatedPayment({ stripe_session_id: null })).toBe(false);
    expect(isFabricatedPayment({})).toBe(false);
  });
});

describe("countsTowardRevenue", () => {
  it("counts a paid row", () => {
    expect(countsTowardRevenue({ status: "paid" })).toBe(true);
  });

  it("does not count anything that is not paid", () => {
    for (const status of ["unpaid", "refunded", "failed", "pending", "", null]) {
      expect(countsTowardRevenue({ status })).toBe(false);
    }
  });

  it("never counts a fabricated row, even when it says paid", () => {
    expect(countsTowardRevenue({ status: "paid", stripe_session_id: "cs_demo_1" })).toBe(false);
  });
});

describe("computeRevenue", () => {
  it("sums paid rows", () => {
    const r = computeRevenue([
      { amount_cents: 10000, status: "paid", created_at: "2026-06-01" },
      { amount_cents: 2500, status: "paid", created_at: "2026-06-02" },
    ]);
    expect(r.grossCents).toBe(12500);
    expect(r.netCents).toBe(12500);
    expect(r.transactions).toBe(2);
  });

  it("SUBTRACTS REFUNDS — no surface used to do this", () => {
    const r = computeRevenue([
      { amount_cents: 10000, amount_refunded_cents: 2500, status: "paid", created_at: "2026-06-01" },
    ]);
    expect(r.grossCents).toBe(10000);
    expect(r.refundedCents).toBe(2500);
    expect(r.netCents).toBe(7500);
  });

  it("gives a fully refunded row no weight", () => {
    const r = computeRevenue([
      { amount_cents: 5000, amount_refunded_cents: 5000, status: "refunded", created_at: "2026-06-01" },
    ]);
    expect(r.netCents).toBe(0);
    expect(r.transactions).toBe(0);
  });

  it("EXCLUDES fabricated rows and reports what it excluded", () => {
    const r = computeRevenue([
      { amount_cents: 10000, status: "paid", created_at: "2026-06-01" },
      { amount_cents: 8825, status: "paid", created_at: "2026-06-02", stripe_session_id: "cs_demo_1" },
    ]);
    expect(r.netCents).toBe(10000);
    expect(r.transactions).toBe(1);
    expect(r.excludedFabricatedCount).toBe(1);
    expect(r.excludedFabricatedCents).toBe(8825);
  });

  it("does not tally a fabricated row that was not even paid", () => {
    const r = computeRevenue([
      { amount_cents: 500, status: "unpaid", created_at: "2026-06-02", stripe_session_id: "cs_demo_1" },
    ]);
    expect(r.excludedFabricatedCount).toBe(0);
    expect(r.excludedFabricatedCents).toBe(0);
  });

  it("ignores non-numeric and missing amounts instead of producing NaN", () => {
    const r = computeRevenue([
      { amount_cents: null, status: "paid", created_at: "2026-06-01" },
      { status: "paid", created_at: "2026-06-02" },
    ]);
    expect(r.netCents).toBe(0);
    expect(Number.isFinite(r.netCents)).toBe(true);
  });

  it("is all zeroes for no rows", () => {
    const r = computeRevenue([]);
    expect(r).toEqual({
      grossCents: 0,
      refundedCents: 0,
      netCents: 0,
      transactions: 0,
      excludedFabricatedCount: 0,
      excludedFabricatedCents: 0,
    });
  });

  describe("with a period window", () => {
    const rows = [
      { amount_cents: 1000, status: "paid", created_at: "2026-06-10T00:00:00Z" },
      { amount_cents: 2000, status: "paid", created_at: "2026-05-10T00:00:00Z" },
      { amount_cents: 4000, status: "paid", created_at: "2025-06-10T00:00:00Z" },
    ];

    it("restricts to one month", () => {
      expect(computeRevenue(rows, inMonth("2026-06")).netCents).toBe(1000);
      expect(computeRevenue(rows, inMonth("2026-05")).netCents).toBe(2000);
    });

    it("restricts to one calendar year", () => {
      expect(computeRevenue(rows, inYear(2026)).netCents).toBe(3000);
      expect(computeRevenue(rows, inYear(2025)).netCents).toBe(4000);
    });

    it("excludes a row with no timestamp, which cannot be placed in a window", () => {
      const undated = [{ amount_cents: 999, status: "paid", created_at: null }];
      expect(computeRevenue(undated, inYear(2026)).netCents).toBe(0);
      // With no window it still counts: the figure is "all time".
      expect(computeRevenue(undated).netCents).toBe(999);
    });
  });
});

describe("invoices are billing, never revenue", () => {
  const invoices = [
    { amount_cents: 15000, status: "paid" },
    { amount_cents: 5000, status: "paid" },
    { amount_cents: 9999, status: "unpaid" },
    { amount_cents: 1111, status: "void" },
  ];

  it("totals what has been marked paid", () => {
    expect(invoicesMarkedPaidCents(invoices)).toBe(20000);
  });

  it("totals what is still owed", () => {
    expect(invoicesOutstandingCents(invoices)).toBe(9999);
  });

  it("ignores voided invoices in both figures", () => {
    expect(invoicesMarkedPaidCents([{ amount_cents: 1111, status: "void" }])).toBe(0);
    expect(invoicesOutstandingCents([{ amount_cents: 1111, status: "void" }])).toBe(0);
  });
});

describe("monthKeyOf", () => {
  it("takes the YYYY-MM prefix of an ISO timestamp", () => {
    expect(monthKeyOf("2026-06-15T12:00:00Z")).toBe("2026-06");
    expect(monthKeyOf("2026-06-15")).toBe("2026-06");
  });
});
