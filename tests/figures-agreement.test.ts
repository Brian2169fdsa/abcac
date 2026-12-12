// ACCEPTANCE TEST for workstream Q: "One definition each for active members and
// revenue, used by Dashboard, AI Agent, Reports and Finance."
//
// The unit tests in figures.test.ts prove the definitions are correct in
// isolation. This file proves the surfaces AGREE — the same rows pushed through
// each surface's own aggregator must come out as the same number. That is the
// property that was broken: four code paths, four answers.
//
// Coverage per surface:
//   AI Agent  — computeKpis / computeTrends in src/lib/admin-analytics.ts
//   Reports   — buildReportsData in src/lib/admin-reports.ts
//   Dashboard — counts `profiles` with account_status = 'approved', which is
//               isActiveMember; asserted against the predicate directly
//   Finance   — calls computeRevenue / invoicesMarkedPaidCents from
//               src/lib/figures.ts, so it is the shared function by construction
//
// Dashboard and Finance are server components that run their own queries, so
// they cannot be invoked here without a database. What IS asserted is that the
// arithmetic they now call is the same arithmetic the other two use; the PR
// notes the browser check that was not available.

import { describe, it, expect } from "vitest";
import { computeKpis, computeTrends, type NeedsAttention } from "@/lib/admin-analytics";
import { buildReportsData } from "@/lib/admin-reports";
import {
  computeRevenue,
  computeMemberFigures,
  isActiveMember,
  inYear,
  invoicesMarkedPaidCents,
} from "@/lib/figures";

const NOW = new Date("2026-06-15T00:00:00Z");

const NA: NeedsAttention = {
  pendingApprovals: 1, pendingCeus: 0, openDocRequests: 0, pendingApplications: 0,
  openRequests: 0, escalations: 0, expiringSoon: 0, total: 1,
};

// One shared fixture, shaped like the real table: real charges, a partial
// refund, a full refund, a seeded demo row, and an invoice that was settled
// through the portal (so a payments row exists for it too).
const PAYMENTS = [
  { amount_cents: 20000, amount_refunded_cents: 0, status: "paid", created_at: "2026-06-01T00:00:00Z", slug: "exam", product_name: "Exam", stripe_session_id: "cs_live_1" },
  { amount_cents: 10000, amount_refunded_cents: 2500, status: "paid", created_at: "2026-06-05T00:00:00Z", slug: "renewal", product_name: "Renewal", stripe_session_id: "cs_live_2" },
  { amount_cents: 5000, amount_refunded_cents: 5000, status: "refunded", created_at: "2026-06-06T00:00:00Z", slug: "exam", product_name: "Exam", stripe_session_id: "cs_live_3" },
  { amount_cents: 7500, amount_refunded_cents: 0, status: "paid", created_at: "2026-02-02T00:00:00Z", slug: "exam", product_name: "Exam", stripe_session_id: "cs_live_4" },
  // Fabricated seeded demo money — must never reach a figure.
  { amount_cents: 8825, amount_refunded_cents: 0, status: "paid", created_at: "2026-06-07T00:00:00Z", slug: "exam", product_name: "Exam", stripe_session_id: "cs_demo_phantom" },
];

// The 12000 invoice is the one a member settled through the portal: the webhook
// wrote BOTH this row and the cs_live_1 payment above. Counting both is the
// double-count this workstream removes.
const INVOICES = [
  { amount_cents: 12000, status: "paid", paid_at: "2026-06-01T00:00:00Z", created_at: "2026-06-01T00:00:00Z" },
  { amount_cents: 3000, status: "unpaid", paid_at: null, created_at: "2026-06-02T00:00:00Z" },
];

const PROFILES = [
  { id: "m1", account_status: "approved", created_at: "2026-06-01T00:00:00Z" },
  { id: "m2", account_status: "approved", created_at: "2026-05-01T00:00:00Z" },
  { id: "m3", account_status: "pending", account_submitted_at: "2026-06-02T00:00:00Z", created_at: "2026-06-02T00:00:00Z" },
  { id: "m4", account_status: "rejected", created_at: "2026-01-02T00:00:00Z" },
];

const CERTS = [
  { member_id: "m1", cert_type: "CAC", status: "active", issued_date: "2026-03-01" },
  { member_id: "m2", cert_type: "CADC", status: "expired", issued_date: "2026-04-01" },
];

/** Net 2026 revenue per the shared definition: 20000 + 7500 + 7500 = 35000. */
const EXPECTED_NET_YTD_CENTS = 35000;
/** Of which June: 20000 + (10000 - 2500) = 27500. */
const EXPECTED_NET_JUNE_CENTS = 27500;

describe("revenue: every surface reports the same number", () => {
  const shared = computeRevenue(PAYMENTS, inYear(2026));

  it("the shared definition is net of refunds, demo rows excluded", () => {
    expect(shared.grossCents).toBe(37500); // 20000 + 10000 + 7500
    expect(shared.refundedCents).toBe(2500);
    expect(shared.netCents).toBe(EXPECTED_NET_YTD_CENTS);
    expect(shared.excludedFabricatedCents).toBe(8825);
  });

  it("AI Agent (computeKpis) matches the shared definition", () => {
    const k = computeKpis({
      certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES,
      needsAttention: NA, now: NOW,
    });
    expect(k.revenueYtdCents).toBe(EXPECTED_NET_YTD_CENTS);
    expect(k.revenueMtdCents).toBe(EXPECTED_NET_JUNE_CENTS);
  });

  it("Reports (buildReportsData) matches the shared definition", () => {
    const data = buildReportsData({
      certs: CERTS, payments: PAYMENTS, products: [], counts: {
        totalProfiles: 4, activeMembers: 2, pendingApprovals: 1, pendingCeus: 0,
      }, now: NOW,
    });
    // Reports charts whole dollars per month; June is the last bucket.
    const june = data.revenueByMonth[data.revenueByMonth.length - 1];
    expect(june.value).toBe(EXPECTED_NET_JUNE_CENTS / 100);
  });

  it("AI Agent and Reports agree month by month", () => {
    const trends = computeTrends(
      { certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES, ceus: [] },
      12, NOW,
    );
    const reports = buildReportsData({
      certs: CERTS, payments: PAYMENTS, products: [], counts: {
        totalProfiles: 4, activeMembers: 2, pendingApprovals: 1, pendingCeus: 0,
      }, now: NOW,
    });
    expect(trends).toHaveLength(reports.revenueByMonth.length);
    trends.forEach((point, i) => {
      // Reports rounds to whole dollars; compare on that basis.
      expect(Math.round(point.revenueCents / 100)).toBe(reports.revenueByMonth[i].value);
    });
  });

  it("no surface adds paid invoices on top of paid payments", () => {
    const k = computeKpis({
      certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES,
      needsAttention: NA, now: NOW,
    });
    // The portal-settled 12000 invoice is reported as BILLING, separately, and
    // is not inside revenue.
    expect(k.invoicesPaidCents).toBe(12000);
    expect(k.revenueYtdCents).toBe(EXPECTED_NET_YTD_CENTS);
    expect(k.revenueYtdCents).not.toBe(EXPECTED_NET_YTD_CENTS + 12000);
    expect(invoicesMarkedPaidCents(INVOICES)).toBe(12000);
  });

  it("the fabricated demo money is in no figure", () => {
    const k = computeKpis({
      certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES,
      needsAttention: NA, now: NOW,
    });
    const trends = computeTrends(
      { certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES, ceus: [] },
      12, NOW,
    );
    const total = trends.reduce((sum, p) => sum + p.revenueCents, 0);
    for (const figure of [k.revenueYtdCents, k.revenueMtdCents, total]) {
      expect(figure).toBeLessThan(EXPECTED_NET_YTD_CENTS + 8825);
    }
    expect(k.excludedFabricatedCents).toBe(8825);
  });
});

describe("active members: every surface reports the same number", () => {
  const shared = computeMemberFigures({ profiles: PROFILES, certs: CERTS });

  it("the shared definition counts approved accounts", () => {
    expect(shared.activeMembers).toBe(2);
    expect(shared.totalProfiles).toBe(4);
    expect(shared.credentialHolders).toBe(1);
  });

  it("AI Agent (computeKpis) matches the shared definition", () => {
    const k = computeKpis({
      certs: CERTS, invoices: INVOICES, payments: PAYMENTS, profiles: PROFILES,
      needsAttention: NA, now: NOW,
    });
    expect(k.activeMembers).toBe(shared.activeMembers);
    expect(k.totalProfiles).toBe(shared.totalProfiles);
    expect(k.credentialHolders).toBe(shared.credentialHolders);
  });

  it("Dashboard's `account_status = approved` filter is the same predicate", () => {
    // The Dashboard counts in the database rather than in JS, so assert the
    // predicate it encodes agrees row for row with isActiveMember.
    const byPredicate = PROFILES.filter(isActiveMember).length;
    const byDashboardFilter = PROFILES.filter((p) => p.account_status === "approved").length;
    expect(byPredicate).toBe(byDashboardFilter);
    expect(byPredicate).toBe(shared.activeMembers);
  });

  it("the member count is never the raw table size", () => {
    // The regression that mattered: the Dashboard and the agent both used to
    // show every profile row, pending and rejected included, labelled "members".
    expect(shared.activeMembers).not.toBe(shared.totalProfiles);
  });

  it("'active members' and 'credential holders' stay different figures", () => {
    expect(shared.activeMembers).not.toBe(shared.credentialHolders);
  });
});
