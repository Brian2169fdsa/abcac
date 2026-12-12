import { describe, it, expect } from "vitest";
import {
  computeKpis,
  computeTrends,
  computeCertsByType,
  type NeedsAttention,
} from "@/lib/admin-analytics";

const NOW = new Date("2026-06-15T00:00:00Z");
const NA: NeedsAttention = {
  pendingApprovals: 2, pendingCeus: 3, openDocRequests: 1, pendingApplications: 4,
  openRequests: 2, escalations: 1, expiringSoon: 5, total: 18,
};

describe("computeKpis", () => {
  const certs = [
    { member_id: "m1", cert_type: "CAC", status: "active", issued_date: "2026-02-01" },
    { member_id: "m1", cert_type: "CADC", status: "active", issued_date: "2026-03-01" }, // same member, 2nd active
    { member_id: "m2", cert_type: "CAC", status: "active", issued_date: "2025-12-01" }, // prior year issue
    { member_id: "m3", cert_type: "CCS", status: "expired", issued_date: "2026-01-10" },
  ];
  const invoices = [
    { amount_cents: 15000, status: "paid", paid_at: "2026-06-05", created_at: "2026-06-01" }, // MTD + YTD
    { amount_cents: 5000, status: "paid", paid_at: "2026-02-05", created_at: "2026-02-01" }, // YTD only
    { amount_cents: 9999, status: "unpaid", created_at: "2026-06-02" }, // ignored
  ];
  const payments = [
    { amount_cents: 2500, status: "paid", created_at: "2026-06-10", stripe_session_id: "cs_live_syn01" }, // MTD + YTD
    { amount_cents: 4000, status: "paid", created_at: "2026-03-10", stripe_session_id: "cs_live_syn02" }, // YTD only
    { amount_cents: 7777, status: "paid", created_at: "2026-06-11", stripe_session_id: "cs_demo_fake" },
  ];
  const profiles = [
    { id: "m1", account_status: "approved" },
    { id: "m2", account_status: "approved" },
    { id: "m3", account_status: "pending", account_submitted_at: "2026-06-01" },
    { id: "m4", account_status: "rejected" },
  ];

  it("computes YTD certs, distinct types, members, credential holders, and revenue windows", () => {
    const k = computeKpis({ certs, invoices, payments, profiles, needsAttention: NA, now: NOW });
    expect(k.certsYtd).toBe(3); // 2026-issued: CAC, CADC, CCS(expired still counts as issued)
    expect(k.certTypeCount).toBe(3); // CAC, CADC, CCS
    expect(k.activeMembers).toBe(2); // approved accounts only — m1, m2
    expect(k.totalProfiles).toBe(4);
    expect(k.credentialHolders).toBe(2); // m1, m2 hold active certs (m1 deduped)
    expect(k.openItems).toBe(18);
  });

  it("reads revenue from the payments ledger ONLY — invoices never add to it", () => {
    const k = computeKpis({ certs, invoices, payments, profiles, needsAttention: NA, now: NOW });
    // The paid June invoice (15000) is NOT revenue: settling an invoice through
    // the portal already wrote a payments row, so adding it double-counts.
    expect(k.revenueMtdCents).toBe(2500);
    expect(k.revenueYtdCents).toBe(2500 + 4000);
    // Invoices are still reported, under their own billing label.
    expect(k.invoicesPaidCents).toBe(15000 + 5000);
  });

  it("reports fabricated rows ALL-TIME, not just this year", () => {
    // The Finance page computes this with no window, so a year-scoped value
    // here would make the two surfaces disagree about one named quantity.
    const k = computeKpis({
      certs: [],
      invoices: [],
      payments: [
        { amount_cents: 1000, status: "paid", created_at: "2026-06-01", stripe_session_id: "cs_demo_a" },
        { amount_cents: 2000, status: "paid", created_at: "2024-03-01", stripe_session_id: "cs_demo_b" },
      ],
      profiles: [],
      needsAttention: NA,
      now: NOW,
    });
    expect(k.excludedFabricatedCents).toBe(3000); // both years, not just 2026
    expect(k.excludedFabricatedCount).toBe(2);
    expect(k.revenueYtdCents).toBe(0);
  });

  it("keeps fabricated cs_demo_ payments out of revenue and reports them", () => {
    const k = computeKpis({ certs, invoices, payments, profiles, needsAttention: NA, now: NOW });
    expect(k.revenueMtdCents).toBe(2500); // the 7777 demo row is in June and excluded
    expect(k.revenueYtdCents).toBe(6500); // 7777 excluded
    expect(k.excludedFabricatedCents).toBe(7777);
  });

  it("subtracts refunds, so a partially refunded payment is netted down", () => {
    const k = computeKpis({
      certs: [],
      invoices: [],
      payments: [
        { amount_cents: 10000, amount_refunded_cents: 2500, status: "paid", created_at: "2026-06-04", stripe_session_id: "cs_live_syn03" },
        { amount_cents: 5000, amount_refunded_cents: 5000, status: "refunded", created_at: "2026-06-05", stripe_session_id: "cs_live_syn04" },
      ],
      profiles: [],
      needsAttention: NA,
      now: NOW,
    });
    expect(k.revenueMtdCents).toBe(7500); // 10000 - 2500; the fully refunded row contributes 0
  });
});

describe("computeTrends", () => {
  it("builds a zero-filled monthly series ending on the current month", () => {
    const t = computeTrends({ certs: [], invoices: [], payments: [], profiles: [], ceus: [] }, 12, NOW);
    expect(t).toHaveLength(12);
    expect(t[11].month).toBe("2026-06");
    expect(t[11].label).toBe("Jun");
    expect(t[0].month).toBe("2025-07");
    expect(t.every((p) => p.revenueCents === 0)).toBe(true);
  });

  it("buckets revenue/certs/members/ceus by month", () => {
    const t = computeTrends(
      {
        certs: [{ issued_date: "2026-06-02" }, { issued_date: "2026-05-20" }],
        invoices: [{ amount_cents: 10000, status: "paid", paid_at: "2026-06-03" }],
        payments: [{ amount_cents: 2000, status: "paid", created_at: "2026-06-09", stripe_session_id: "cs_live_syn05" }],
        profiles: [{ created_at: "2026-06-01" }],
        // ceu_records has no created_at — migration 001 calls the insert
        // timestamp `submitted_at`. The fixture used the column that does not
        // exist, which is how the live query selecting it went unnoticed.
        ceus: [{ completion_date: "2026-05-01" }, { submitted_at: "2026-06-12" }],
      },
      12,
      NOW,
    );
    const jun = t.find((p) => p.month === "2026-06")!;
    const may = t.find((p) => p.month === "2026-05")!;
    // Payments ledger only: the 10000 paid invoice is billing, not revenue.
    expect(jun.revenueCents).toBe(2000);
    expect(jun.certsIssued).toBe(1);
    expect(jun.newMembers).toBe(1);
    expect(jun.ceusLogged).toBe(1);
    expect(may.certsIssued).toBe(1);
    expect(may.ceusLogged).toBe(1);
  });
});

describe("computeCertsByType", () => {
  it("counts active certs by type, descending, ignoring non-active", () => {
    const slices = computeCertsByType([
      { cert_type: "CAC", status: "active" },
      { cert_type: "CAC", status: "active" },
      { cert_type: "CADC", status: "active" },
      { cert_type: "CCS", status: "expired" },
    ]);
    expect(slices).toEqual([
      { certType: "CAC", count: 2 },
      { certType: "CADC", count: 1 },
    ]);
  });

  it("is empty-safe", () => {
    expect(computeCertsByType([])).toEqual([]);
  });
});
