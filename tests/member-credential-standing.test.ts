import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  computeCompliance,
  governingCredential,
  requirementLabel,
  requirementsFromSchedule,
  standingNote,
  REQUIREMENT_UNSET_LABEL,
  REQUIREMENT_UNSET_NOTE,
  type CeuLike,
  type CredentialLike,
} from "@/lib/ceu-compliance";
import { findScheduleFor, type CertSchedule } from "@/lib/schedules";
import { getFormWorkflow, renewalWorkflowForCredential } from "@/lib/form-library";

// ---------------------------------------------------------------------------
// THE THREE MEMBER STATES.
//
// Every CEU surface used to pick its cert_schedules row the same way: the
// soonest-expiring credential whose status is "active". That is correct for one
// of ABCAC's three member states and wrong for the other two.
//
//   • no credential  — was told "ABCAC has not published this requirement yet",
//     which is false: there is no credential, so there is nothing to publish.
//   • expired        — roughly 144 of the 260 live certifications, the legacy
//     roster being invited in. Also told ABCAC had published nothing, about a
//     CAC whose 40/3/3 schedule has been published for years. The sentence
//     tells the member to wait for ABCAC when what they came to do is reinstate.
//   • active         — unchanged.
//
// governingCredential() now decides the row AND names the state, in the one
// interpreter, so the dashboard, the CEU tracker and anything else agree.
//
// No real member data appears here: every row below is synthetic.
// ---------------------------------------------------------------------------

const CAC: CertSchedule = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

/** CPRS-A: migration 066 inserts the row with every CEU requirement NULL. */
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

const SCHEDULES = [CAC, CPRS_A];

const cert = (over: Partial<CredentialLike> = {}): CredentialLike => ({
  cert_type: "CAC",
  status: "active",
  expiration_date: "2027-06-30",
  ...over,
});

describe("governingCredential — the three member states", () => {
  it("state 1: no credential on file governs nothing", () => {
    const result = governingCredential([]);
    expect(result.standing).toBe("none");
    expect(result.credential).toBeNull();
  });

  it("state 2: an active credential governs", () => {
    const result = governingCredential([cert()]);
    expect(result.standing).toBe("active");
    expect(result.credential?.cert_type).toBe("CAC");
  });

  it("state 3: an expired credential still governs, it is not 'none'", () => {
    const result = governingCredential([cert({ status: "expired", expiration_date: "2024-01-31" })]);
    expect(result.standing).toBe("expired");
    expect(result.credential?.cert_type).toBe("CAC");
  });

  it("picks the SOONEST-expiring active credential — the next renewal to be ready for", () => {
    const result = governingCredential([
      cert({ cert_type: "CCS", expiration_date: "2028-01-01" }),
      cert({ cert_type: "CADAC", expiration_date: "2026-12-31" }),
    ]);
    expect(result.standing).toBe("active");
    expect(result.credential?.cert_type).toBe("CADAC");
  });

  it("an active credential outranks an expired one", () => {
    const result = governingCredential([
      cert({ cert_type: "CAC", status: "expired", expiration_date: "2020-01-01" }),
      cert({ cert_type: "CCS", status: "active", expiration_date: "2027-09-30" }),
    ]);
    expect(result.standing).toBe("active");
    expect(result.credential?.cert_type).toBe("CCS");
  });

  it("with several lapsed credentials the MOST RECENTLY expired governs", () => {
    const result = governingCredential([
      cert({ cert_type: "CAC", status: "expired", expiration_date: "2015-06-30" }),
      cert({ cert_type: "CADAC", status: "expired", expiration_date: "2023-06-30" }),
    ]);
    expect(result.standing).toBe("expired");
    expect(result.credential?.cert_type).toBe("CADAC");
  });

  it("a revoked credential never governs — its requirement is not the member's to meet", () => {
    const result = governingCredential([cert({ status: "revoked", expiration_date: "2027-06-30" })]);
    expect(result.standing).toBe("none");
    expect(result.credential).toBeNull();
  });

  it("a revoked credential is skipped in favour of a real one", () => {
    const result = governingCredential([
      cert({ cert_type: "CCS", status: "revoked", expiration_date: "2030-01-01" }),
      cert({ cert_type: "CAC", status: "expired", expiration_date: "2024-01-31" }),
    ]);
    expect(result.standing).toBe("expired");
    expect(result.credential?.cert_type).toBe("CAC");
  });

  it("an active credential with no expiration date still governs", () => {
    const result = governingCredential([cert({ expiration_date: null })]);
    expect(result.standing).toBe("active");
    expect(result.credential?.cert_type).toBe("CAC");
  });

  it("a dated active credential is preferred over an undated one", () => {
    const result = governingCredential([
      cert({ cert_type: "CCS", expiration_date: null }),
      cert({ cert_type: "CADAC", expiration_date: "2027-01-31" }),
    ]);
    expect(result.credential?.cert_type).toBe("CADAC");
  });
});

describe("what each state is scored against", () => {
  it("state 1 (no credential): no requirement, and the note does not blame ABCAC", () => {
    const { credential, standing } = governingCredential([]);
    const requirements = requirementsFromSchedule(findScheduleFor(SCHEDULES, credential?.cert_type));
    const compliance = computeCompliance([], requirements);
    expect(compliance.status).toBe("unknown");
    expect(compliance.compliant).toBe(false);
    expect(requirementLabel(compliance.requiredTotal)).toBe(REQUIREMENT_UNSET_LABEL);
    // The copy must say there is nothing to renew, NOT that ABCAC has not
    // published a figure.
    expect(standingNote(standing)).not.toBe(REQUIREMENT_UNSET_NOTE);
    expect(standingNote(standing)).toMatch(/do not hold an ABCAC credential yet/i);
    expect(standingNote(standing)).not.toMatch(/not published this requirement/i);
  });

  it("state 2 (active CAC): scored against the published 40 / 3 / 3", () => {
    const records: CeuLike[] = [
      { hours: 34, category: "General", status: "approved" },
      { hours: 3, category: "Ethics", status: "approved" },
      { hours: 3, category: "Cultural Diversity", status: "approved" },
    ];
    const { credential, standing } = governingCredential([cert()]);
    const compliance = computeCompliance(
      records,
      requirementsFromSchedule(findScheduleFor(SCHEDULES, credential?.cert_type)),
    );
    expect(standing).toBe("active");
    expect(compliance.requiredTotal).toBe(40);
    expect(compliance.remaining).toBe(0);
    expect(compliance.status).toBe("compliant");
  });

  it("state 3 (expired CAC): still scored against 40, never 'not set'", () => {
    const records: CeuLike[] = [{ hours: 12, category: "General", status: "approved" }];
    const { credential, standing } = governingCredential([
      cert({ status: "expired", expiration_date: "2024-01-31" }),
    ]);
    const compliance = computeCompliance(
      records,
      requirementsFromSchedule(findScheduleFor(SCHEDULES, credential?.cert_type)),
    );
    expect(standing).toBe("expired");
    // This is the regression: it used to come back null / "not set".
    expect(compliance.requiredTotal).toBe(40);
    expect(compliance.remaining).toBe(28);
    expect(compliance.status).toBe("behind");
    expect(standingNote(standing)).toMatch(/expired/i);
    expect(standingNote(standing)).not.toMatch(/not published this requirement/i);
  });

  it("an active credential ABCAC really has not measured still reads 'not set'", () => {
    // CPRS-A: the one state where REQUIREMENT_UNSET_NOTE is the truth.
    const { credential, standing } = governingCredential([cert({ cert_type: "CPRS-A" })]);
    const compliance = computeCompliance(
      [{ hours: 10, category: "General", status: "approved" }],
      requirementsFromSchedule(findScheduleFor(SCHEDULES, credential?.cert_type)),
    );
    expect(standing).toBe("active");
    expect(compliance.status).toBe("unknown");
    expect(compliance.compliant).toBe(false);
    expect(requirementLabel(compliance.requiredTotal)).toBe(REQUIREMENT_UNSET_LABEL);
    expect(standingNote(standing)).toBe(REQUIREMENT_UNSET_NOTE);
  });

  it("requirementLabel(null) is 'not set' — never 40, never 0", () => {
    expect(requirementLabel(null)).toBe("not set");
    expect(requirementLabel(null)).not.toBe("40");
    expect(requirementLabel(null)).not.toBe("0");
  });
});

describe("the CEU nag cannot contradict its own number", () => {
  // The dashboard action item fired on `!compliant && remaining !== null`.
  // `compliant` is false whenever ANY requirement is unmet, so a member holding
  // all 40 hours but one Ethics hour short was told "0 CEU hours still needed".
  it("a member with the full total but a category shortfall has remaining === 0", () => {
    const compliance = computeCompliance(
      [
        { hours: 38, category: "General", status: "approved" },
        { hours: 2, category: "Ethics", status: "approved" },
        { hours: 3, category: "Cultural Diversity", status: "approved" },
      ],
      requirementsFromSchedule(CAC),
    );
    expect(compliance.remaining).toBe(0);
    expect(compliance.compliant).toBe(false);
    expect(compliance.ethicsRemaining).toBe(1);
    // So "hours short" and "something short" are different questions, and the
    // dashboard has to ask the second one to decide what copy to print.
    const hoursShort = compliance.remaining !== null && compliance.remaining > 0;
    const categoriesShort = [
      compliance.ethicsRemaining,
      compliance.culturalRemaining,
      compliance.clinicalSupervisionRemaining,
    ].filter((r) => r !== null && r > 0);
    expect(hoursShort).toBe(false);
    expect(categoriesShort).toEqual([1]);
  });
});

describe("renewalWorkflowForCredential", () => {
  it("maps every ABCAC credential onto a packet that really exists", () => {
    for (const credential of ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPRS-A", "CPS"]) {
      const key = renewalWorkflowForCredential(credential);
      expect(key, credential).toBeTruthy();
      expect(getFormWorkflow(key as string), credential).toBeTruthy();
    }
  });

  it("puts the three counselor credentials on the one counselor packet", () => {
    expect(renewalWorkflowForCredential("CAC")).toBe("renewal:counselor");
    expect(renewalWorkflowForCredential("CADAC")).toBe("renewal:counselor");
    expect(renewalWorkflowForCredential("AADC")).toBe("renewal:counselor");
  });

  it("renews a CPRS-A on the CPRS packet", () => {
    expect(renewalWorkflowForCredential("CPRS-A")).toBe("renewal:cprs");
  });

  it("is case- and whitespace-insensitive (legacy rows carry both spellings)", () => {
    expect(renewalWorkflowForCredential("  cadac ")).toBe("renewal:counselor");
  });

  it("suggests nothing rather than something wrong for an unknown credential", () => {
    expect(renewalWorkflowForCredential("LPC")).toBeUndefined();
    expect(renewalWorkflowForCredential(null)).toBeUndefined();
    expect(renewalWorkflowForCredential("")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Source-level guards. These are the two failures that cannot be caught by
// unit-testing a pure function: a surface that stops reading the interpreter,
// and a surface that prints Postgres at a member.
// ---------------------------------------------------------------------------

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

describe("every CEU surface reads the one interpreter", () => {
  const SURFACES = [
    "src/app/(portal)/account/page.tsx",
    "src/app/(portal)/account/ceus/page.tsx",
  ];

  it("picks the governing credential through governingCredential(), not its own active-only filter", () => {
    for (const file of SURFACES) {
      const src = read(file);
      expect(src, file).toContain("governingCredential");
      expect(src, file).toContain("requirementsFromSchedule");
    }
  });

  it("never hard-codes the counselor 40 / 3 / 3 as a requirement figure", () => {
    for (const file of SURFACES) {
      const src = read(file);
      expect(src, file).not.toMatch(/required(Total|Ethics|Cultural)\s*[?]{2}\s*\d/);
      expect(src, file).not.toMatch(/-hour requirement`?\s*:\s*`?40/);
    }
  });
});

describe("no member-facing surface prints a raw database error", () => {
  const MEMBER_FILES = [
    "src/components/account/ceu-record-actions.tsx",
    "src/components/account/document-actions.tsx",
    "src/components/portal-forms.tsx",
    "src/components/ceu-submit-form.tsx",
    "src/components/messages-panel.tsx",
    "src/components/profile-form.tsx",
    "src/app/(portal)/account/certification-sync/save-certification-sync.ts",
  ];

  it("has no alert(error.message) / setError(err.message) anywhere", () => {
    for (const file of MEMBER_FILES) {
      const src = read(file);
      // `alert(error.message)` put the constraint name on a member's screen.
      expect(src, file).not.toMatch(/alert\(\s*\w*(error|err)\w*\.message\s*\)/i);
      // `err instanceof Error ? err.message : ...` leaks StorageError text,
      // because a Supabase StorageError IS an Error.
      expect(src, file).not.toMatch(/instanceof Error\s*\?\s*\w+\.message/);
      // A server action returning `error.message` is printed verbatim by its form.
      expect(src, file).not.toMatch(/error:\s*error\??\.message/);
    }
  });

  it("routes failures through logAndMask so staff still get the real reason", () => {
    for (const file of MEMBER_FILES) {
      expect(read(file), file).toContain("logAndMask");
    }
  });
});

describe("a failed read is never rendered as 'you have nothing'", () => {
  const READ_SURFACES = [
    "src/app/(portal)/account/ceus/page.tsx",
    "src/app/(portal)/account/documents/page.tsx",
    "src/app/(portal)/account/activity/page.tsx",
    "src/app/(portal)/account/certification/page.tsx",
    "src/components/messages-panel.tsx",
  ];

  it("captures the Supabase error and shows the member a load notice", () => {
    for (const file of READ_SURFACES) {
      const src = read(file);
      expect(src, file).toMatch(/error:\s*\w*[Ee]rror|\.error\b/);
      // The MASK, named: `loadError` alone proved only that a variable exists,
      // so this passed while every one of these five surfaces was masked with
      // the PACKET sentence. None of them has a packet on it.
      expect(src, file).toMatch(/MEMBER_READ_ERROR|MEMBER_MESSAGES_LOAD_ERROR/);
      expect(src, file).not.toMatch(/\bMEMBER_LOAD_ERROR\b/);
    }
  });
});
