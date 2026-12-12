import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  CEU_CATEGORIES,
  computeCompliance,
  requirementLabel,
  requirementsFromSchedule,
  REQUIREMENT_UNSET_LABEL,
  UNSET_REQUIREMENTS,
  type CeuLike,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT, findScheduleFor, type CertSchedule } from "@/lib/schedules";

// ---------------------------------------------------------------------------
// WORKSTREAM I — the CEU requirement comes from a credential's cert_schedules
// row, not from a fixed 40 / 3 / 3, and a requirement ABCAC has NOT settled is
// reported as unknown rather than as zero or as met.
//
// The open items these tests pin down deliberately:
//   • CPRS ethics / cultural-diversity hours are an open ABCAC decision. The
//     row carries whatever number is on it today, flagged unconfirmed.
//   • CPRS-A has no published requirement at all → "not set", never scored.
//   • CCS needs 6 clinical-supervision hours. That number IS known.
//
// No real member data appears here: every record below is synthetic.
// ---------------------------------------------------------------------------

/** A counselor credential: fully measured, confirmed. */
const CADAC: CertSchedule = {
  credential_type: "CADAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

/** CCS: 6 clinical-supervision hours, the one hard number the fix plan gives. */
const CCS: CertSchedule = {
  credential_type: "CCS",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 6,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: false,
  grace_period_days: 0,
};

/** CPRS: numbers present but placeholders — ABCAC has not ratified them. */
const CPRS: CertSchedule = {
  credential_type: "CPRS",
  renewal_cycle_months: 24,
  ceu_total_required: 20,
  ceu_ethics_required: 2,
  ceu_cultural_required: 2,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: false,
  grace_period_days: 0,
};

/** CPRS-A: nothing published. */
const CPRS_A: CertSchedule = {
  credential_type: "CPRS-A",
  renewal_cycle_months: 24,
  ceu_total_required: null,
  ceu_ethics_required: null,
  ceu_cultural_required: null,
  ceu_clinical_supervision_required: null,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: false,
  grace_period_days: 0,
};

/** CPS: 40 hours of which at most 20 may be in-service training. */
const CPS: CertSchedule = {
  credential_type: "CPS",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: 20,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

const ALL = [CADAC, CCS, CPRS, CPRS_A, CPS];

function approved(hours: number, category: string): CeuLike {
  return { hours, category, status: "approved" };
}

describe("schedule lookup drives the requirement", () => {
  it("finds a credential's row case- and whitespace-insensitively", () => {
    expect(findScheduleFor(ALL, " cprs-a ")?.credential_type).toBe("CPRS-A");
    expect(findScheduleFor(ALL, "ccs")?.credential_type).toBe("CCS");
  });

  it("reads the per-credential numbers rather than 40/3/3", () => {
    const cprs = requirementsFromSchedule(findScheduleFor(ALL, "CPRS"));
    expect(cprs.total).toBe(20);
    expect(cprs.ethics).toBe(2);
    expect(cprs.cultural).toBe(2);
    expect(cprs.confirmed).toBe(false);

    const ccs = requirementsFromSchedule(findScheduleFor(ALL, "CCS"));
    expect(ccs.clinicalSupervision).toBe(6);
  });

  it("a credential with NO schedule row is unknown, not the counselor 40/3/3", () => {
    const req = requirementsFromSchedule(findScheduleFor(ALL, "SOME-NEW-CREDENTIAL"));
    expect(req).toEqual(UNSET_REQUIREMENTS);
    expect(req.total).toBeNull();
    expect(req.confirmed).toBe(false);
  });

  it("a legacy select that never asked for the new columns keeps its old meaning", () => {
    // Pre-066 queries selected only 016's columns. An ABSENT key means "not
    // queried" (no supervisory requirement, assume confirmed); a key that is
    // present and null means "ABCAC has not set this".
    const legacy = requirementsFromSchedule({
      ceu_total_required: 40,
      ceu_ethics_required: 3,
      ceu_cultural_required: 3,
    });
    expect(legacy.clinicalSupervision).toBe(0);
    expect(legacy.confirmed).toBe(true);

    const explicitlyUnset = requirementsFromSchedule({
      ceu_total_required: 40,
      ceu_ethics_required: 3,
      ceu_cultural_required: 3,
      ceu_clinical_supervision_required: null,
    });
    expect(explicitlyUnset.clinicalSupervision).toBeNull();
  });

  it("the shared select constant names every requirement column", () => {
    for (const col of [
      "ceu_total_required",
      "ceu_ethics_required",
      "ceu_cultural_required",
      "ceu_clinical_supervision_required",
      "ceu_in_service_max",
      "ceu_requirements_confirmed",
    ]) {
      expect(CERT_SCHEDULE_SELECT).toContain(col);
    }
  });
});

describe("an unconfirmed / unpublished requirement is never 0 and never met", () => {
  const plenty = [
    approved(60, "General"),
    approved(10, "Ethics"),
    approved(10, "Cultural Diversity"),
    approved(10, "Clinical Supervision"),
  ];

  it("CPRS-A: hours far past any plausible requirement are still not compliant", () => {
    const result = computeCompliance(plenty, requirementsFromSchedule(CPRS_A));
    expect(result.status).toBe("unknown");
    expect(result.compliant).toBe(false);
    expect(result.requiredTotal).toBeNull();
    expect(result.remaining).toBeNull();
    expect(result.percent).toBeNull();
    expect(result.unknownRequirements).toContain("total hours");
    expect(result.unknownRequirements).toContain("Ethics hours");
    expect(result.unknownRequirements).toContain("Cultural Diversity hours");
    // The approved hours are still counted and shown — only the scoring stops.
    expect(result.totalApproved).toBe(90);
  });

  it("an unset requirement renders as \"not set\", never as 0", () => {
    const result = computeCompliance(plenty, requirementsFromSchedule(CPRS_A));
    expect(requirementLabel(result.requiredTotal)).toBe(REQUIREMENT_UNSET_LABEL);
    expect(requirementLabel(result.requiredTotal)).not.toBe("0");
    expect(requirementLabel(result.requiredEthics)).toBe(REQUIREMENT_UNSET_LABEL);
    expect(requirementLabel(6)).toBe("6");
  });

  it("CPRS: placeholder numbers still score, but are flagged provisional", () => {
    const result = computeCompliance(
      [approved(18, "General"), approved(2, "Ethics"), approved(2, "Cultural Diversity")],
      requirementsFromSchedule(CPRS),
    );
    expect(result.status).toBe("compliant");
    expect(result.compliant).toBe(true);
    // The UI must be able to label this, so it is never quoted as final.
    expect(result.requirementsConfirmed).toBe(false);
  });

  it("a confirmed counselor credential is plain compliant", () => {
    const result = computeCompliance(
      [approved(34, "General"), approved(3, "Ethics"), approved(3, "Cultural Diversity")],
      requirementsFromSchedule(CADAC),
    );
    expect(result.status).toBe("compliant");
    expect(result.requirementsConfirmed).toBe(true);
  });
});

describe("the two new categories count toward the right requirement", () => {
  it("Clinical Supervision and In-Service are offered to members", () => {
    expect(CEU_CATEGORIES).toContain("Clinical Supervision");
    expect(CEU_CATEGORIES).toContain("In-Service");
  });

  it("CCS: 6 clinical-supervision hours are required and are measured separately", () => {
    const records = [
      approved(20, "General"),
      approved(8, "In-Service"),
      approved(3, "Ethics"),
      approved(3, "Cultural Diversity"),
      approved(6, "Clinical Supervision"),
    ];
    const result = computeCompliance(records, requirementsFromSchedule(CCS));
    expect(result.totalApproved).toBe(40);
    expect(result.clinicalSupervision).toBe(6);
    expect(result.inService).toBe(8);
    expect(result.requiredClinicalSupervision).toBe(6);
    expect(result.clinicalSupervisionRemaining).toBe(0);
    expect(result.compliant).toBe(true);
  });

  it("CCS: 40 hours with no clinical supervision is NOT compliant", () => {
    const records = [
      approved(34, "General"),
      approved(3, "Ethics"),
      approved(3, "Cultural Diversity"),
    ];
    const result = computeCompliance(records, requirementsFromSchedule(CCS));
    expect(result.totalApproved).toBe(40);
    expect(result.status).toBe("behind");
    expect(result.compliant).toBe(false);
    expect(result.clinicalSupervisionRemaining).toBe(6);
  });

  it("clinical-supervision hours also count toward the total", () => {
    const result = computeCompliance([approved(6, "Clinical Supervision")], requirementsFromSchedule(CCS));
    expect(result.totalApproved).toBe(6);
    expect(result.remaining).toBe(34);
  });

  it("in-service hours above the credential's ceiling do not inflate the total", () => {
    const records = [
      approved(20, "General"),
      approved(30, "In-Service"), // CPS allows at most 20
      approved(3, "Ethics"),
      approved(3, "Cultural Diversity"),
    ];
    const result = computeCompliance(records, requirementsFromSchedule(CPS));
    expect(result.inService).toBe(30);
    expect(result.inServiceExcluded).toBe(10);
    // 56 raw hours, 46 countable.
    expect(result.totalApproved).toBe(46);
    expect(result.compliant).toBe(true);
  });

  it("with no ceiling configured, every in-service hour counts", () => {
    const result = computeCompliance(
      [approved(30, "In-Service"), approved(7, "General"), approved(3, "Ethics"), approved(3, "Cultural Diversity")],
      requirementsFromSchedule(CADAC),
    );
    expect(result.inServiceExcluded).toBe(0);
    expect(result.totalApproved).toBe(43);
    expect(result.compliant).toBe(true);
  });

  it("only approved records count, whatever the category", () => {
    const result = computeCompliance(
      [
        { hours: 6, category: "Clinical Supervision", status: "pending" },
        { hours: 10, category: "In-Service", status: "rejected" },
      ],
      requirementsFromSchedule(CCS),
    );
    expect(result.clinicalSupervision).toBe(0);
    expect(result.inService).toBe(0);
    expect(result.totalApproved).toBe(0);
  });
});

describe("renewal at the boundary", () => {
  // Exactly-met is renewable; one tenth of an hour short is not. CEU hours are
  // NUMERIC(4,1) in the database, so a fractional shortfall is real.
  it("exactly the required hours in every category → compliant, nothing remaining", () => {
    const result = computeCompliance(
      [
        approved(31, "General"),
        approved(3, "Ethics"),
        approved(3, "Cultural Diversity"),
        approved(6, "Clinical Supervision"),
      ],
      requirementsFromSchedule(CCS),
    );
    expect(result.totalApproved).toBe(43);
    expect(result.remaining).toBe(0);
    expect(result.ethicsRemaining).toBe(0);
    expect(result.culturalRemaining).toBe(0);
    expect(result.clinicalSupervisionRemaining).toBe(0);
    expect(result.compliant).toBe(true);
    expect(result.percent).toBe(100);
  });

  it("0.5 of a clinical-supervision hour short → not compliant", () => {
    const result = computeCompliance(
      [
        approved(34, "General"),
        approved(3, "Ethics"),
        approved(3, "Cultural Diversity"),
        approved(5.5, "Clinical Supervision"),
      ],
      requirementsFromSchedule(CCS),
    );
    expect(result.clinicalSupervisionRemaining).toBe(0.5);
    expect(result.compliant).toBe(false);
    expect(result.status).toBe("behind");
  });

  it("total met exactly but one category short → still behind", () => {
    const result = computeCompliance(
      [approved(37, "General"), approved(3, "Ethics")],
      requirementsFromSchedule(CADAC),
    );
    expect(result.remaining).toBe(0);
    expect(result.percent).toBe(100);
    expect(result.culturalRemaining).toBe(3);
    expect(result.compliant).toBe(false);
  });

  it("over the required hours never reports negative remaining", () => {
    const result = computeCompliance(
      [approved(100, "General"), approved(9, "Ethics"), approved(9, "Cultural Diversity")],
      requirementsFromSchedule(CADAC),
    );
    expect(result.remaining).toBe(0);
    expect(result.ethicsRemaining).toBe(0);
    expect(result.percent).toBe(100);
  });
});

describe("migration 066", () => {
  const sql = readFileSync(
    path.join(process.cwd(), "supabase/migrations/066_ceu_schedule_requirements.sql"),
    "utf8",
  );
  // Statements only: the file's comments quote the old 40/3/3 expressions and
  // use words like "update" in prose, which would otherwise match.
  const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  it("is additive: no DELETE or UPDATE against member CEU records", () => {
    expect(statements).not.toMatch(/delete\s+from/i);
    expect(statements).not.toMatch(/update\s+public\.ceu_records/i);
    // Every UPDATE statement targets the reference table only.
    const updates = statements.match(/update\s+(public\.)?[a-z_]+/gi) ?? [];
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) {
      expect(u.toLowerCase()).toContain("cert_schedules");
    }
  });

  it("records the CCS clinical-supervision requirement of 6 hours", () => {
    expect(statements).toMatch(/ceu_clinical_supervision_required\s*=\s*6/);
    expect(statements).toContain("WHERE credential_type = 'CCS'");
  });

  it("adds CPRS-A with no invented requirement and marks CPRS provisional", () => {
    expect(statements).toContain("'CPRS-A'");
    expect(statements).toMatch(/ceu_requirements_confirmed\s*=\s*false/);
  });

  it("drops a category CHECK by definition rather than by a guessed name", () => {
    expect(statements).toContain("pg_get_constraintdef");
    expect(statements).toContain("ILIKE '%category%'");
  });

  it("stops the renewal-candidate view coalescing requirements to 40/3/3", () => {
    expect(statements).not.toContain("COALESCE(s.ceu_total_required, 40)");
    expect(statements).toContain("ceu_requirements_known");
  });
});
