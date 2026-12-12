// ABCAC — the assistant TOOL LAYER never hands the model a fact it does not
// have.
//
// ── The defect ──────────────────────────────────────────────────────────────
// Two reads in src/lib/assistant/ dropped their error, and supabase-js RESOLVES
// a failed query (`{ data: null, error }`, nothing thrown — postgrest-js only
// throws under `throwOnError`, which this repo never sets), so `?? []` turned
// every failure into an empty table and the tools stated the emptiness as fact:
//
//   • planning-tools.ts `fetchSchedules()` discarded the error inside a
//     try/catch that a query error never reaches. An unreadable
//     `cert_schedules` became an empty schedule list, `computeCompliance`
//     reported "unknown", and the staff plan emitted "ABCAC has not set the
//     total hours, … for this credential … Set the figures in Admin → Cert
//     Schedules" — ABCAC told its own configuration was missing and sent to
//     re-enter figures that are almost certainly already there (any failed
//     read does this — not an outstanding migration; 066 is applied, measured,
//     per src/lib/ceu-compliance.ts, "The fourth state").
//
//   • member-tools.ts `get_my_ceu_status` dropped BOTH of its own errors and
//     threw away the `readFailed` flag #234 had already added to
//     `fetchSchedules()`. A failed `certifications` read made
//     `activeCerts.length === 0`, so the member-facing assistant said "No
//     active credential on file" to a holder of two and handed the model
//     ABCAC's 40/3/3 counselor schedule as their denominator; a failed
//     `ceu_records` read reported 0 approved hours to a member holding dozens.
//
// ── What is pinned here, in BOTH directions ─────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every group has its twin. A member who genuinely holds NO active credential
// must still get "No active credential on file" and the 40/3/3 note; an
// installation that genuinely has NO `cert_schedules` rows must still get
// "ABCAC has not set the …" and, in the member tool, a per-credential claim of
// "unpublished". Both are reachable states and both are easy to break by
// over-firing the new branch.
//
// The branch enumeration is independent of the source's own branch structure:
// it drives buildPlan over a product of INPUT values and compares the set of
// CEU steps that come out against a fixture table written out here, in both
// directions, with every list's length pinned. Narrowing a branch therefore
// fails rather than merely shortening the loop. Source-text assertions are made
// against `blankComments(...)`, so a comment in the source cannot satisfy one.
//
// Sibling suites: tests/member-plan-requirement-truth.test.ts (#234, the member
// plan), tests/cert-sync-refusal-cause.test.ts (#235).
//
// Every id, row and hour below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

import { blankComments } from "./helpers/supabase-queries";
import {
  buildPlan,
  getPlanningExecutors,
  type CertRow,
  type MemberPlan,
  type MemberStatusSummary,
  type PlanStep,
} from "@/lib/assistant/planning-tools";
import { getMemberExecutors } from "@/lib/assistant/member-tools";
import {
  CEU_HOURS_UNAVAILABLE_NOTE,
  CREDENTIALS_UNAVAILABLE_NOTE,
  REQUIREMENT_UNAVAILABLE_PLAN_NOTE,
  REQUIREMENT_UNAVAILABLE_PLANNING_NOTE,
  type CeuLike,
  type ComplianceResult,
  type RequirementClaim,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT, type CertSchedule } from "@/lib/schedules";

const ROOT = path.resolve(__dirname, "..");
/** Source with comments blanked: our own prose cannot satisfy an assertion. */
const code = (rel: string) => blankComments(readFileSync(path.join(ROOT, rel), "utf8"));

const PLANNING_SRC = "src/lib/assistant/planning-tools.ts";
const MEMBER_SRC = "src/lib/assistant/member-tools.ts";

const MEMBER_ID = "00000000-0000-4000-8000-000000000041";

// ── The sentences at issue ─────────────────────────────────────────────────

/** False whenever nobody could read `cert_schedules`. Staff-facing. */
const BLAMES_ABCACS_CONFIG = "ABCAC has not set the";
/** The instruction that wasted the administrator's time. */
const SENDS_STAFF_TO_RE_ENTER = "Set the figures in Admin → Cert Schedules.";
/** False whenever nobody could read `certifications`. Member-facing. */
const DENIES_THE_CREDENTIAL = "No active credential on file";
/** The invented denominator that came with it. */
const INVENTED_SCHEDULE = "general counselor schedule (40/3/3)";

/** A real PostgREST failure shape; its text must never reach the model. */
const PG_MESSAGE = "column cert_schedules.ceu_in_service_max does not exist";
const dbError = () => ({
  code: "42703",
  message: PG_MESSAGE,
  details: `Failing statement: select ${CERT_SCHEDULE_SELECT} from cert_schedules`,
  hint: null,
});
const DB_WORDS = /does not exist|Failing statement|42703|PGRST|relation "/i;

// ── Synthetic fixtures ─────────────────────────────────────────────────────

/** 12 approved hours, all General: a real figure the member owns. */
const HOURS = 12;
const APPROVED_HOURS: CeuLike[] = [{ hours: HOURS, category: "General", status: "approved" }];

const ACTIVE_CAC: CertRow = {
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  expiration_date: "2027-06-30",
};

/** CAC: 40/3/3, published for years. */
const CAC_SCHEDULE: CertSchedule = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
  notes: null,
} as unknown as CertSchedule;

/** A row that EXISTS with every CEU figure null — genuinely unset. */
const UNSET_SCHEDULE: CertSchedule = {
  ...CAC_SCHEDULE,
  ceu_total_required: null,
  ceu_ethics_required: null,
  ceu_cultural_required: null,
  ceu_clinical_supervision_required: null,
  ceu_requirements_confirmed: false,
} as unknown as CertSchedule;

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE PURE DECISION: buildPlan's renewal CEU steps, enumerated from inputs.
// ═══════════════════════════════════════════════════════════════════════════

/** The three things a caller can say about whether the requirement was READ. */
const READABLE_FLAGS = [true, false, undefined] as const;

/**
 * The three schedule shapes a caller can hand in, named independently of how
 * planning-tools happens to branch on them. `missing` is an installation with
 * no row for this credential at all; `unset` is a row whose figures are null.
 */
const SCHEDULE_SHAPES = {
  published: CAC_SCHEDULE,
  unset: UNSET_SCHEDULE,
  missing: null,
} as const;

function renewalPlan(
  readable: boolean | undefined,
  shape: keyof typeof SCHEDULE_SHAPES,
): MemberPlan {
  return buildPlan({
    memberId: MEMBER_ID,
    goal: "renewal",
    certs: [ACTIVE_CAC],
    ceus: APPROVED_HOURS,
    docs: [],
    applications: [],
    schedule: SCHEDULE_SHAPES[shape],
    asOf: "2026-12-12",
    ...(readable === undefined ? {} : { ceuRequirementReadable: readable }),
  });
}

const ceuSteps = (plan: MemberPlan): PlanStep[] => plan.steps.filter((s) => s.category === "ceu");

/**
 * THE FIXTURE TABLE. One row per state the CEU side of a renewal plan may be
 * in, with the claim it must make and the steps it must emit — written out
 * here rather than read off the source, and cross-checked against what the
 * source actually produces in both directions below.
 */
const EXPECTED: Array<{
  state: string;
  claim: RequirementClaim;
  steps: Array<{ title: string; detail: string }>;
}> = [
  {
    state: "unavailable",
    claim: "unavailable",
    steps: [
      {
        title: "CEU requirement could not be read",
        detail: REQUIREMENT_UNAVAILABLE_PLANNING_NOTE,
      },
    ],
  },
  {
    state: "unpublished",
    claim: "unpublished",
    steps: [
      {
        title: "CEU requirement not published for this credential",
        detail:
          "ABCAC has not set the total hours, Ethics hours, Cultural Diversity hours, " +
          `Clinical Supervision hours for this credential, so renewal readiness cannot be scored. ${HOURS} ` +
          "approved hours are on file. Set the figures in Admin → Cert Schedules.",
      },
    ],
  },
  {
    state: "scored",
    claim: "published",
    steps: [
      {
        title: "Earn 28 more CEU hour(s)",
        detail: `${HOURS} of 40 approved CEU hours on file. 28 more needed for renewal.`,
      },
      {
        title: "Earn 3 more Ethics CEU hour(s)",
        detail: "Ethics requirement is 3 hour(s); 3 still needed.",
      },
      {
        title: "Earn 3 more Cultural Diversity CEU hour(s)",
        detail: "Cultural Diversity requirement is 3 hour(s); 3 still needed.",
      },
    ],
  },
];

/** Which fixture row each (flag, shape) combination must land on. */
function expectedStateFor(
  readable: boolean | undefined,
  shape: keyof typeof SCHEDULE_SHAPES,
): string {
  // A failed read outranks whatever the emptied data then implies — the
  // precedence requirementClaim() gives "unavailable" in lib/ceu-compliance.
  if (readable === false) return "unavailable";
  return shape === "published" ? "scored" : "unpublished";
}

describe("the renewal plan's CEU steps — every branch, enumerated from the inputs", () => {
  const combinations = READABLE_FLAGS.flatMap((readable) =>
    (Object.keys(SCHEDULE_SHAPES) as Array<keyof typeof SCHEDULE_SHAPES>).map((shape) => ({
      readable,
      shape,
      plan: renewalPlan(readable, shape),
    })),
  );

  it("the product itself is the size it claims to be", () => {
    // 3 readable flags × 3 schedule shapes. If either list is trimmed the
    // sweeps below get shorter without failing, so the sizes are pinned here.
    expect(READABLE_FLAGS).toHaveLength(3);
    expect(Object.keys(SCHEDULE_SHAPES)).toHaveLength(3);
    expect(combinations).toHaveLength(9);
    expect(EXPECTED).toHaveLength(3);
    expect(new Set(EXPECTED.map((e) => e.state)).size).toBe(3);
    expect(EXPECTED.flatMap((e) => e.steps)).toHaveLength(5);
  });

  it("every combination lands on its fixture row, word for word", () => {
    for (const { readable, shape, plan } of combinations) {
      const want = EXPECTED.find((e) => e.state === expectedStateFor(readable, shape));
      const where = `readable=${String(readable)} shape=${shape}`;
      expect(want, where).toBeDefined();
      expect(plan.ceu_requirement_claim, where).toBe(want!.claim);
      expect(
        ceuSteps(plan).map((s) => ({ title: s.title, detail: s.detail })),
        where,
      ).toEqual(want!.steps);
    }
  });

  it("and the plan produces NO CEU sentence the fixture table does not account for", () => {
    // The direction that catches a branch being ADDED as well as one being
    // DELETED: the set of CEU sentences the source can produce over these
    // inputs is compared with the set written out above, both ways.
    const produced = new Set(combinations.flatMap((c) => ceuSteps(c.plan).map((s) => s.detail)));
    const fixture = new Set(EXPECTED.flatMap((e) => e.steps.map((s) => s.detail)));
    expect([...produced].sort()).toEqual([...fixture].sort());
    expect(produced.size).toBe(5);
    const claims = new Set(combinations.map((c) => c.plan.ceu_requirement_claim));
    expect([...claims].sort()).toEqual(["published", "unavailable", "unpublished"]);
  });

  it("an initial-certification plan reads no requirement, so it claims nothing", () => {
    for (const readable of READABLE_FLAGS) {
      const plan = buildPlan({
        memberId: MEMBER_ID,
        goal: "initial certification",
        certs: [],
        ceus: [],
        docs: [],
        applications: [],
        asOf: "2026-12-12",
        ...(readable === undefined ? {} : { ceuRequirementReadable: readable }),
      });
      expect(plan.ceu_requirement_claim, `readable=${String(readable)}`).toBeUndefined();
      expect(JSON.stringify(plan)).not.toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
    }
  });
});

describe("the new flag defaults to readable, so no existing caller changes meaning", () => {
  it("omitting it is identical to passing true, in every schedule shape", () => {
    for (const shape of Object.keys(SCHEDULE_SHAPES) as Array<keyof typeof SCHEDULE_SHAPES>) {
      expect(renewalPlan(undefined, shape), shape).toEqual(renewalPlan(true, shape));
    }
  });

  it("but passing false is NOT identical — the flag has to do something", () => {
    for (const shape of Object.keys(SCHEDULE_SHAPES) as Array<keyof typeof SCHEDULE_SHAPES>) {
      expect(renewalPlan(false, shape), shape).not.toEqual(renewalPlan(true, shape));
    }
  });
});

describe("a plan built on a failed read states nothing about ABCAC's configuration", () => {
  const plan = () => renewalPlan(false, "missing");

  it("does not say ABCAC has not set the figures, nor send staff to re-enter them", () => {
    const text = JSON.stringify(plan());
    expect(text).not.toContain(BLAMES_ABCACS_CONFIG);
    expect(text).not.toContain(SENDS_STAFF_TO_RE_ENTER);
    expect(text).not.toMatch(/has not (?:set|published)/i);
  });

  it("says the requirement could not be read, and refuses the false reading by name", () => {
    const step = ceuSteps(plan())[0];
    expect(step.title).toBe("CEU requirement could not be read");
    expect(step.detail).toBe(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
    expect(step.detail).toContain("could not be read just now");
    expect(step.detail).toContain("not a statement that the figures are missing");
  });

  it("scores nothing and invents no figure, even if the emptied data left one behind", () => {
    // Unreachable from the real caller (a failed read leaves no row), and
    // pinned anyway: no future shuffle may let leftover figures be scored on
    // the strength of a read that did not answer.
    const forced = renewalPlan(false, "published");
    const steps = ceuSteps(forced);
    expect(steps).toHaveLength(1);
    expect(steps[0].detail).toBe(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
    expect(JSON.stringify(forced)).not.toMatch(/Earn \d+ more/);
    expect(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE).not.toMatch(/\d/);
  });

  it("carries no due date on the step, which would read as a deadline for work", () => {
    expect(ceuSteps(plan())[0].due_date).toBeNull();
  });

  it("never reads as 'CEU requirements appear satisfied'", () => {
    const satisfied = buildPlan({
      memberId: MEMBER_ID,
      goal: "renewal",
      certs: [ACTIVE_CAC],
      ceus: [],
      docs: [],
      applications: [],
      schedule: null,
      ceuRequirementReadable: false,
      asOf: "2026-12-12",
    });
    expect(satisfied.note).toBeUndefined();
    expect(JSON.stringify(satisfied)).not.toContain("appear satisfied");
  });

  it("still returns the rest of the plan rather than failing", () => {
    expect(plan().steps.some((s) => s.category === "renewal")).toBe(true);
    expect(plan().draft_only).toBe(true);
  });
});

describe("the plan keeps the sentences that are TRUE", () => {
  it("an installation with NO cert_schedules row still reads 'ABCAC has not set …'", () => {
    // The over-firing direction: a read that answered and came back empty is
    // not a failure, and this is today's correct answer for it.
    for (const shape of ["missing", "unset"] as const) {
      const step = ceuSteps(renewalPlan(true, shape))[0];
      expect(step.title, shape).toBe("CEU requirement not published for this credential");
      expect(step.detail, shape).toContain(BLAMES_ABCACS_CONFIG);
      expect(step.detail, shape).toContain(SENDS_STAFF_TO_RE_ENTER);
      expect(step.detail, shape).toContain(`${HOURS} approved hours are on file`);
      expect(step.detail, shape).not.toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
    }
  });

  it("and that step is still dated with the other CEU work", () => {
    // Unchanged behaviour: only the read-failure step is undated.
    expect(ceuSteps(renewalPlan(true, "missing"))[0].due_date).toBe("2027-05-31");
  });

  it("the true sentence still exists in the source, once", () => {
    // Over-correcting — deleting the sentence rather than qualifying it —
    // would pass every negative assertion above.
    const text = code(PLANNING_SRC);
    expect(text.split(SENDS_STAFF_TO_RE_ENTER)).toHaveLength(2);
    expect(text.split(BLAMES_ABCACS_CONFIG)).toHaveLength(2);
  });

  it("a published requirement is still scored, with its shortfall named", () => {
    const steps = ceuSteps(renewalPlan(true, "published"));
    expect(steps.map((s) => s.title)).toEqual([
      "Earn 28 more CEU hour(s)",
      "Earn 3 more Ethics CEU hour(s)",
      "Earn 3 more Cultural Diversity CEU hour(s)",
    ]);
    expect(renewalPlan(true, "published").ceu_requirement_claim).toBe("published");
  });

  it("a member who has met a published requirement still gets the satisfied note", () => {
    const met = buildPlan({
      memberId: MEMBER_ID,
      goal: "renewal",
      certs: [ACTIVE_CAC],
      ceus: [
        { hours: 40, category: "General", status: "approved" },
        { hours: 3, category: "Ethics", status: "approved" },
        { hours: 3, category: "Cultural Diversity", status: "approved" },
      ],
      docs: [],
      applications: [],
      schedule: CAC_SCHEDULE,
      asOf: "2026-12-12",
    });
    expect(met.steps).toHaveLength(1);
    expect(met.note).toContain("appear satisfied");
    expect(met.ceu_requirement_claim).toBe("published");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE EXECUTORS. A fake client whose chosen tables FAIL rather than empty.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The house fake (tests/assistant-member-plan-tool.test.ts), extended so any
 * table can be made to resolve `{ data: null, error }` — which is what
 * supabase-js does on failure — rather than come back empty. `rows` is keyed by
 * table; `fail` names the tables whose read did not answer.
 */
function fakeClient(
  rows: Record<string, unknown>,
  fail: readonly string[] = [],
): { sb: SupabaseClient; reads: string[] } {
  const reads: string[] = [];
  function builder(table: string) {
    let head = false;
    const resolve = () => {
      if (fail.includes(table)) return { data: null, error: dbError(), count: null };
      if (head) return { data: null, count: 0, error: null };
      return { data: rows[table] ?? [], error: null };
    };
    const api: Record<string, unknown> = {
      select(_cols?: string, opts?: { head?: boolean }) {
        if (opts?.head) head = true;
        return api;
      },
      eq: () => api,
      order: () => api,
      limit: () => api,
      maybeSingle: () => Promise.resolve(resolve()),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
        Promise.resolve(resolve()).then(ok, bad),
    };
    return api;
  }
  const sb = {
    from(table: string) {
      reads.push(table);
      return builder(table);
    },
  } as unknown as SupabaseClient;
  return { sb, reads };
}

const PROFILE_ROW = { first_name: "Fixture", last_name: "Member" };

/** Every table the two tool surfaces read, answering truthfully. */
const HEALTHY_ROWS: Record<string, unknown> = {
  profiles: PROFILE_ROW,
  certifications: [ACTIVE_CAC],
  ceu_records: APPROVED_HOURS,
  documents: [],
  applications: [],
  cert_schedules: [CAC_SCHEDULE],
};

let errorLog: string[];

beforeEach(() => {
  errorLog = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errorLog.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function planningExecutors(fail: readonly string[], rows = HEALTHY_ROWS) {
  const { sb } = fakeClient(rows, fail);
  return getPlanningExecutors({ sb, admin: sb });
}

const createPlan = async (fail: readonly string[], rows = HEALTHY_ROWS): Promise<MemberPlan> =>
  JSON.parse(
    String(await planningExecutors(fail, rows).create_plan({ member_id: MEMBER_ID, goal: "renewal" })),
  ) as MemberPlan;

describe("create_plan on an unreadable cert_schedules", () => {
  it("claims 'unavailable' in a field of its own, not only in prose", async () => {
    const plan = await createPlan(["cert_schedules"]);
    expect(plan.ceu_requirement_claim).toBe("unavailable");
  });

  it("does not tell staff ABCAC failed to publish, nor to re-enter the figures", async () => {
    const text = JSON.stringify(await createPlan(["cert_schedules"]));
    expect(text).not.toContain(BLAMES_ABCACS_CONFIG);
    expect(text).not.toContain(SENDS_STAFF_TO_RE_ENTER);
    expect(text).toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
  });

  it("leaks no Postgres text to the model, which would repeat it", async () => {
    const text = JSON.stringify(await createPlan(["cert_schedules"]));
    expect(text).not.toContain(PG_MESSAGE);
    expect(text).not.toMatch(DB_WORDS);
  });

  it("logs the real error server-side rather than swallowing it", async () => {
    await createPlan(["cert_schedules"]);
    expect(errorLog.join("\n")).toContain("[assistant/planning-tools] cert_schedules read failed:");
    expect(errorLog.join("\n")).toContain(PG_MESSAGE);
  });

  it("still returns a usable plan", async () => {
    const plan = await createPlan(["cert_schedules"]);
    expect(plan.draft_only).toBe(true);
    expect(plan.steps.some((s) => s.category === "renewal")).toBe(true);
  });
});

describe("create_plan keeps today's answer where the read ANSWERED", () => {
  it("an installation with no cert_schedules rows still gets the 'not published' step", async () => {
    // Over-firing guard: an empty table is not a failed read.
    const plan = await createPlan([], { ...HEALTHY_ROWS, cert_schedules: [] });
    expect(plan.ceu_requirement_claim).toBe("unpublished");
    const text = JSON.stringify(plan);
    expect(text).toContain(BLAMES_ABCACS_CONFIG);
    expect(text).toContain(SENDS_STAFF_TO_RE_ENTER);
    expect(text).not.toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
    expect(errorLog.join("\n")).not.toContain("cert_schedules read failed");
  });

  it("a published schedule is still scored", async () => {
    const plan = await createPlan([]);
    expect(plan.ceu_requirement_claim).toBe("published");
    expect(JSON.stringify(plan)).toContain("Earn 28 more CEU hour(s)");
  });
});

describe("draft_message never puts the false sentence over ABCAC's signature", () => {
  const draft = async (fail: readonly string[], rows = HEALTHY_ROWS): Promise<string> =>
    JSON.parse(
      String(
        await planningExecutors(fail, rows).draft_message({
          member_id: MEMBER_ID,
          brief: "Your renewal window is open.",
          include_plan_goal: "renewal",
        }),
      ),
    ).draft as string;

  it("omits it when the schedule read failed", async () => {
    const text = await draft(["cert_schedules"]);
    expect(text).not.toContain(BLAMES_ABCACS_CONFIG);
    expect(text).not.toContain(SENDS_STAFF_TO_RE_ENTER);
    expect(text).not.toMatch(DB_WORDS);
    expect(text).toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
  });

  it("but still weaves in the real shortfall when it was read", async () => {
    const text = await draft([]);
    expect(text).toContain("Earn 28 more CEU hour(s)");
    expect(text).not.toContain(REQUIREMENT_UNAVAILABLE_PLANNING_NOTE);
  });
});

describe("summarize_member_status says which of the three its ceu block is", () => {
  const summary = async (fail: readonly string[], rows = HEALTHY_ROWS): Promise<MemberStatusSummary> =>
    JSON.parse(
      String(await planningExecutors(fail, rows).summarize_member_status({ member_id: MEMBER_ID })),
    ) as MemberStatusSummary;

  it("'unavailable' when the schedule read failed — the null remaining is not a figure", async () => {
    const s = await summary(["cert_schedules"]);
    expect(s.ceu_requirement_claim).toBe("unavailable");
    expect(s.ceu.remaining).toBeNull();
    expect(JSON.stringify(s)).not.toMatch(DB_WORDS);
  });

  it("'unpublished' when the table answered and holds no row for the credential", async () => {
    const s = await summary([], { ...HEALTHY_ROWS, cert_schedules: [] });
    expect(s.ceu_requirement_claim).toBe("unpublished");
    expect(s.ceu.status).toBe("unknown");
  });

  it("'published' when there is a real figure, and the score is unchanged", async () => {
    const s = await summary([]);
    expect(s.ceu_requirement_claim).toBe("published");
    expect(s.ceu.remaining).toBe(28);
    expect(s.ceu.totalApproved).toBe(HOURS);
  });

  it("'no-credential' for a member with nothing on file", async () => {
    const s = await summary([], { ...HEALTHY_ROWS, certifications: [] });
    expect(s.ceu_requirement_claim).toBe("no-credential");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. get_my_ceu_status — the member-facing tool, read by read.
// ═══════════════════════════════════════════════════════════════════════════

interface CeuStatusResult {
  requirement_claim?: RequirementClaim;
  unreadable?: string[];
  compliance?: ComplianceResult | null;
  note?: string;
  perCredential?: Array<{
    credential: string | null;
    requirement_claim: RequirementClaim;
    compliance: ComplianceResult;
  }>;
}

async function ceuStatus(
  fail: readonly string[],
  rows = HEALTHY_ROWS,
): Promise<{ raw: string; parsed: CeuStatusResult }> {
  const { sb } = fakeClient(rows, fail);
  const raw = String(await getMemberExecutors({ sb, uid: MEMBER_ID }).get_my_ceu_status({}));
  return { raw, parsed: JSON.parse(raw) as CeuStatusResult };
}

/**
 * THE FAILURE-MODE TABLE. One row per read behind this tool, written out
 * independently of the source and cross-checked against the tables the source
 * actually reads, in both directions, in the group below.
 */
const FAILURE_MODES = [
  {
    table: "ceu_records",
    /** The member's own hours are unknown, so no figure may be reported. */
    complianceIsNull: true,
    note: CEU_HOURS_UNAVAILABLE_NOTE,
    logged: "[assistant/member-tools] ceu_records read failed:",
  },
  {
    table: "certifications",
    complianceIsNull: false,
    note: CREDENTIALS_UNAVAILABLE_NOTE,
    logged: "[assistant/member-tools] certifications read failed:",
  },
  {
    table: "cert_schedules",
    complianceIsNull: false,
    note: REQUIREMENT_UNAVAILABLE_PLAN_NOTE,
    logged: "[assistant/member-tools] cert_schedules read failed:",
  },
] as const;

describe("get_my_ceu_status — each read that did not answer is named as such", () => {
  it("the table covers exactly the reads this tool makes, and no others", () => {
    // Cross-checked in BOTH directions against the source, so a read added
    // without a guard fails here rather than quietly shortening the sweep.
    const src = code(MEMBER_SRC);
    const body = src.slice(
      src.indexOf("async get_my_ceu_status()"),
      src.indexOf("async get_my_renewals()"),
    );
    expect(body.length).toBeGreaterThan(200);
    const direct = new Set([...body.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]));
    // cert_schedules is read through the shared fetchSchedules() helper.
    expect(body).toContain("fetchSchedules()");
    const schedulesHelper = src.slice(
      src.indexOf("async function fetchSchedules()"),
      src.indexOf("async get_my_overview()"),
    );
    expect(schedulesHelper.length).toBeGreaterThan(200);
    expect([...new Set([...schedulesHelper.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]))]).toEqual([
      "cert_schedules",
    ]);
    expect([...direct].sort()).toEqual(["certifications", "ceu_records"]);
    expect(FAILURE_MODES.map((m) => m.table).sort()).toEqual(
      [...direct, "cert_schedules"].sort(),
    );
    expect(FAILURE_MODES).toHaveLength(3);
  });

  it("every single-read failure claims 'unavailable', names the table, and says so", async () => {
    for (const mode of FAILURE_MODES) {
      const { raw, parsed } = await ceuStatus([mode.table]);
      const where = mode.table;
      expect(parsed.requirement_claim, where).toBe("unavailable");
      expect(parsed.unreadable, where).toEqual([mode.table]);
      expect(parsed.note, where).toContain(mode.note);
      expect(parsed.perCredential, where).toBeUndefined();
      // Never the two false statements the emptied data used to produce.
      expect(raw, where).not.toContain(DENIES_THE_CREDENTIAL);
      expect(raw, where).not.toContain(INVENTED_SCHEDULE);
      // Nor the raw Postgres text, which the model would read out.
      expect(raw, where).not.toContain(PG_MESSAGE);
      expect(raw, where).not.toMatch(DB_WORDS);
      // The detail still reaches the server log.
      expect(errorLog.join("\n"), where).toContain(mode.logged);
      expect(errorLog.join("\n"), where).toContain(PG_MESSAGE);
      errorLog = [];
    }
  });

  it("reports hours only where the hours themselves were read", async () => {
    for (const mode of FAILURE_MODES) {
      const { raw, parsed } = await ceuStatus([mode.table]);
      const where = mode.table;
      if (mode.complianceIsNull) {
        // "0 approved hours" to a member holding dozens is the lie here.
        expect(parsed.compliance, where).toBeNull();
        expect(raw, where).not.toContain("totalApproved");
      } else {
        expect(parsed.compliance?.totalApproved, where).toBe(HOURS);
        // …and no requirement to measure them against.
        expect(parsed.compliance?.requiredTotal, where).toBeNull();
        expect(parsed.compliance?.remaining, where).toBeNull();
      }
    }
  });

  it("names every failed read when more than one fails", async () => {
    const all = FAILURE_MODES.map((m) => m.table);
    const { parsed } = await ceuStatus(all);
    expect(parsed.unreadable?.slice().sort()).toEqual(all.slice().sort());
    expect(parsed.requirement_claim).toBe("unavailable");
    expect(parsed.compliance).toBeNull();
    for (const mode of FAILURE_MODES) expect(parsed.note).toContain(mode.note);
  });

  it("a failed certifications read invents no credential and no denominator", async () => {
    const { raw, parsed } = await ceuStatus(["certifications"]);
    expect(raw).not.toContain(DENIES_THE_CREDENTIAL);
    expect(raw).not.toContain("40");
    expect(parsed.note).toContain("not a statement that you hold none");
  });

  it("a failed ceu_records read is not reported as nothing logged", async () => {
    const { parsed } = await ceuStatus(["ceu_records"]);
    expect(parsed.note).toContain("not a statement that you have logged none");
    expect(parsed.note).not.toContain("0 ");
  });
});

describe("get_my_ceu_status keeps today's answers for the empty-but-TRUE states", () => {
  const noCerts = () => ceuStatus([], { ...HEALTHY_ROWS, certifications: [] });

  it("a member who genuinely holds none is claimed 'no-credential', nothing unreadable", async () => {
    // Over-firing guard #1. This read ANSWERED; the member really has none, so
    // the new branch must not fire and nothing may be reported as unreadable.
    const { parsed } = await noCerts();
    expect(parsed.requirement_claim).toBe("no-credential");
    expect(parsed.unreadable).toEqual([]);
    expect(errorLog).toEqual([]);
    expect(parsed.note).not.toContain(CREDENTIALS_UNAVAILABLE_NOTE);
    expect(parsed.note).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(parsed.note).not.toContain(CEU_HOURS_UNAVAILABLE_NOTE);
  });

  it("…and still gets today's sentence and its 40/3/3 figures, word for word", async () => {
    const { raw, parsed } = await noCerts();
    expect(raw).toContain(DENIES_THE_CREDENTIAL);
    expect(raw).toContain(INVENTED_SCHEDULE);
    expect(parsed.note).toBe(
      "No active credential on file, so there is no cert_schedules row to read. " +
        "Figures below are ABCAC's general counselor schedule (40/3/3), not this member's requirement.",
    );
    // The 40/3/3 figures are still reported, labelled as ABCAC's general rule.
    expect(parsed.compliance).not.toBeNull();
    expect(parsed.compliance?.requiredTotal).toBe(40);
    expect(parsed.compliance?.requiredEthics).toBe(3);
    expect(parsed.compliance?.totalApproved).toBe(HOURS);
  });

  it("a member whose non-active credentials ALL read fine still gets it", async () => {
    const { parsed } = await ceuStatus([], {
      ...HEALTHY_ROWS,
      certifications: [{ ...ACTIVE_CAC, status: "expired" }],
    });
    expect(parsed.requirement_claim).toBe("no-credential");
    expect(parsed.unreadable).toEqual([]);
  });

  const noSchedules = () => ceuStatus([], { ...HEALTHY_ROWS, cert_schedules: [] });

  it("an installation with genuinely no cert_schedules rows reports nothing unreadable", async () => {
    // Over-firing guard #2: a read that answered with [] is not a failure.
    const { raw, parsed } = await noSchedules();
    expect(parsed.unreadable).toEqual([]);
    expect(parsed.requirement_claim).toBeUndefined();
    expect(raw).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(raw).not.toContain("unavailable");
    expect(errorLog).toEqual([]);
  });

  it("…and the member is still told, per credential, that it is not published", async () => {
    const { parsed } = await noSchedules();
    expect(parsed.perCredential).toHaveLength(1);
    expect(parsed.perCredential?.[0].credential).toBe("CAC");
    expect(parsed.perCredential?.[0].requirement_claim).toBe("unpublished");
    expect(parsed.perCredential?.[0].compliance.status).toBe("unknown");
    expect(parsed.perCredential?.[0].compliance.requiredTotal).toBeNull();
    // Their own hours are still theirs.
    expect(parsed.perCredential?.[0].compliance.totalApproved).toBe(HOURS);
  });

  it("a published schedule is still scored, per credential", async () => {
    const { parsed } = await ceuStatus([]);
    expect(parsed.unreadable).toEqual([]);
    expect(parsed.perCredential?.[0].requirement_claim).toBe("published");
    expect(parsed.perCredential?.[0].compliance.remaining).toBe(28);
    expect(parsed.requirement_claim).toBeUndefined();
  });

  it("two active credentials are still claimed one by one, not as a pair", async () => {
    // The case the defect was worst for: a failed `certifications` read told
    // this member they hold nothing. Read properly, each credential keeps its
    // own requirement — one published, one ABCAC has not set.
    const { parsed } = await ceuStatus([], {
      ...HEALTHY_ROWS,
      certifications: [ACTIVE_CAC, { ...ACTIVE_CAC, cert_type: "CPRS-A", cert_number: "CPRS-0000" }],
      cert_schedules: [CAC_SCHEDULE, { ...UNSET_SCHEDULE, credential_type: "CPRS-A" }],
    });
    expect(parsed.unreadable).toEqual([]);
    expect(parsed.perCredential?.map((c) => [c.credential, c.requirement_claim])).toEqual([
      ["CAC", "published"],
      ["CPRS-A", "unpublished"],
    ]);
    expect(parsed.perCredential?.[0].compliance.requiredTotal).toBe(40);
    expect(parsed.perCredential?.[1].compliance.requiredTotal).toBeNull();
  });

  it("the 40/3/3 sentence still exists in the source, once", () => {
    // It is TRUE for a member with no credential, and deleting it would pass
    // every negative assertion above.
    const text = code(MEMBER_SRC);
    expect(text.split(DENIES_THE_CREDENTIAL)).toHaveLength(2);
    expect(text.split(INVENTED_SCHEDULE)).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE MECHANISM. Asserted against comment-blanked source, so the prose
//    explaining the fix cannot satisfy an assertion about the fix.
// ═══════════════════════════════════════════════════════════════════════════

describe("both reads bind their error rather than relying on a try/catch", () => {
  it("planning-tools' fetchSchedules binds `error` and returns a readFailed flag", () => {
    const text = code(PLANNING_SRC);
    expect(text).toMatch(/const \{ data, error \} = await client\s*\n?\s*\.from\("cert_schedules"\)/);
    expect(text).toContain("readFailed: true");
    expect(text).toContain("readFailed: false");
    // The dead form: `{ data }` alone, which a query error resolves into.
    expect(text).not.toMatch(/const \{ data \} = await client/);
  });

  it("…and keeps a catch, because a transport throw is still possible", () => {
    expect(code(PLANNING_SRC)).toMatch(/catch \(err\)[\s\S]{0,200}readFailed: true/);
  });

  it("get_my_ceu_status binds both of its own errors and consumes readFailed", () => {
    const text = code(MEMBER_SRC);
    expect(text).toContain("const { data: ceus, error: ceuError } = ceuRead;");
    expect(text).toContain("const { data: certs, error: certError } = certRead;");
    expect(text).toContain("if (scheduleRead.readFailed) unreadable.push(\"cert_schedules\");");
    // The destructure the defect was made of, which dropped all three errors
    // at once. (create_my_plan further down the file still writes
    // `{ data: ceus }`, so this is scoped to the statement, not the file.)
    expect(text).not.toMatch(/\[\{ data: ceus \}, \{ data: certs \}, \{ schedules \}\]/);
    const body = text.slice(
      text.indexOf("async get_my_ceu_status()"),
      text.indexOf("async get_my_renewals()"),
    );
    expect(body.length).toBeGreaterThan(200);
    expect(body).not.toMatch(/\{ data: ceus \}/);
    expect(body).not.toMatch(/\{ data: certs \}/);
  });

  it("neither file reaches for logAndMask, which has no member page to answer here", () => {
    // Deliberate: the masked sentence a caller shows comes from the named
    // refusals in lib/ceu-compliance, and logAndMask's return value would be
    // the wrong one (MEMBER_SAVE_ERROR, "we could not save your work").
    for (const file of [PLANNING_SRC, MEMBER_SRC]) {
      expect(code(file), file).not.toContain("logAndMask");
      expect(code(file), file).toContain("console.error(");
    }
  });

  it("neither tool reaches for REQUIREMENT_UNSET_NOTE", () => {
    // Not dead code — `standingNote("active")` returns it and three member
    // PAGES print it (lib/ceu-compliance:456, account/ceus, account/renewals,
    // account) — but it is a member-page sentence about their own progress, and
    // a tool result is neither of those. These two files take their wording
    // from the four "unavailable" notes instead.
    for (const file of [PLANNING_SRC, MEMBER_SRC]) {
      expect(code(file), file).not.toContain("REQUIREMENT_UNSET_NOTE");
    }
    expect(code("src/lib/ceu-compliance.ts")).toContain("return REQUIREMENT_UNSET_NOTE;");
  });
});
