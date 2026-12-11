import { describe, expect, it } from "vitest";
import { credentialReadiness } from "@/app/(portal)/account/renewals/readiness";
import type { CertSchedule } from "@/lib/schedules";

const schedules: CertSchedule[] = [
  { credential_type: "CADAC", renewal_cycle_months: 24, ceu_total_required: 40, ceu_ethics_required: 3, ceu_cultural_required: 3, grace_period_days: 30 },
  { credential_type: "CPRS", renewal_cycle_months: 24, ceu_total_required: 20, ceu_ethics_required: 6, ceu_cultural_required: 0, grace_period_days: 30 },
];

const ceus = [
  { hours: 18, category: "General", status: "approved" },
  { hours: 3, category: "Ethics", status: "approved" },
  { hours: 3, category: "Cultural Diversity", status: "approved" },
  { hours: 30, category: "General", status: "pending" }, // not approved: never counts
];

const cert = (id: string, cert_type: string | null, expiration_date: string | null, status = "active") => ({
  id, cert_type, cert_number: `N-${id}`, status, expiration_date,
});

const AS_OF = "2026-06-15";

describe("credentialReadiness — one row per active credential, each on its own schedule", () => {
  const rows = credentialReadiness(
    [cert("late", "CADAC", "2027-03-01"), cert("soon", "CPRS", "2026-08-01"), cert("past", "CADAC", "2026-05-01"), cert("nodate", "CCS", null)],
    ceus,
    schedules,
    AS_OF,
  );

  it("does not stop at the soonest-expiring credential", () => {
    expect(rows.map((r) => r.cert.id)).toEqual(["past", "soon", "late", "nodate"]);
  });

  it("measures each credential against its own requirements", () => {
    const byId = Object.fromEntries(rows.map((r) => [r.cert.id, r]));
    // CADAC: 40 / 3 / 3 → 24 approved, 16 short.
    expect(byId.late.compliance).toMatchObject({ requiredTotal: 40, requiredEthics: 3, requiredCultural: 3, totalApproved: 24, remaining: 16, compliant: false });
    // CPRS: 20 total (met) but 6 ethics (3 short) → still not compliant, for a different reason.
    expect(byId.soon.compliance).toMatchObject({ requiredTotal: 20, requiredEthics: 6, requiredCultural: 0, remaining: 0, ethicsRemaining: 3, compliant: false });
    expect(byId.soon.hasSchedule).toBe(true);
    // No cert_schedules row → default 40 / 3 / 3, and says so.
    expect(byId.nodate.hasSchedule).toBe(false);
    expect(byId.nodate.compliance.requiredTotal).toBe(40);
  });

  it("keeps an active credential that is past its expiration date and flags it expired", () => {
    const past = rows.find((r) => r.cert.id === "past")!;
    expect(past.expired).toBe(true);
    expect(past.daysUntilExpiration).toBe(-45);
    expect(rows.filter((r) => r.expired).map((r) => r.cert.id)).toEqual(["past"]);
    expect(rows.find((r) => r.cert.id === "nodate")).toMatchObject({ expired: false, daysUntilExpiration: null });
  });

  it("expiring today is not expired yet", () => {
    expect(credentialReadiness([cert("today", "CADAC", AS_OF)], ceus, schedules, AS_OF)[0]).toMatchObject({ expired: false, daysUntilExpiration: 0 });
  });

  it("ignores credentials that are not active", () => {
    expect(credentialReadiness([cert("x", "CADAC", "2027-01-01", "suspended"), cert("y", "CADAC", "2027-01-01", "expired")], ceus, schedules, AS_OF)).toEqual([]);
  });

  it("a fully compliant credential reports compliant", () => {
    const full = credentialReadiness([cert("ok", "CPRS", "2027-01-01")], [{ hours: 14, category: "General", status: "approved" }, { hours: 6, category: "Ethics", status: "approved" }], schedules, AS_OF);
    expect(full[0].compliance.compliant).toBe(true);
  });
});
