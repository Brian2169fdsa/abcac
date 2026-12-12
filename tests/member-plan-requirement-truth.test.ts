// ABCAC — the "Earn your CEUs" STEP never reports a read failure as a job
// ABCAC has not done.
//
// ── The defect ──────────────────────────────────────────────────────────────
// PR #230 closed this on three page surfaces and shipped the decision helper
// (`requirementClaim`, lib/ceu-compliance). One place was left: the guided plan
// in src/lib/member-plan.ts, whose step 4 printed, in ABCAC's own voice,
//
//   "ABCAC has not published the renewal requirement for your credential yet,
//    so your hours are recorded but not scored."
//
// whenever `ceuCompliance.remaining`/`requiredTotal` came back null. Those are
// null for TWO reasons: ABCAC really has not scheduled the credential, and the
// `cert_schedules` read FAILED. supabase-js resolves a failed query
// (`{ data: null, error }`, nothing thrown), so `(data as T[]) ?? []` turns an
// unreadable table into an empty one, `computeCompliance` reports "unknown",
// and the plan blamed ABCAC for a fault in the portal.
//
// The plan reaches three surfaces, so the sentence was said three ways:
//   • the member dashboard's "Your Next Steps" rail — under its OWN banner
//     admitting the requirement could not be loaded;
//   • the staff console's read-only mirror of that rail;
//   • the member-facing ASSISTANT, which speaks it with nothing beside it.
//
// ── What is pinned here, in both directions ─────────────────────────────────
// Refusing to make a TRUE statement is as much a bug as making a false one, so
// every group below has a twin: a genuinely unpublished requirement must still
// read "ABCAC has not published …", and a published one must still be scored.
//
// The enumeration in "every branch of the step, and no others" is deliberately
// independent of the source's branch structure: it drives buildMemberPlan over
// a product of INPUT values and compares the set of details that come out
// against a fixture table, pinned by length. Narrowing or deleting a branch in
// the source shrinks that set and fails here; adding one grows it and fails
// here too.
//
// No jsdom, no react-testing-library (project rule): the pages are async server
// components, invoked as the plain functions they are, and the element tree is
// walked for the strings it would print — the harness from
// tests/ceu-requirement-read-failure.test.ts.
//
// Every id and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

const MEMBER_ID = "00000000-0000-4000-8000-000000000031";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import { buildMemberPlan, type MemberPlanInput, type PlanStep } from "@/lib/member-plan";
import { REQUIREMENT_UNAVAILABLE_PLAN_NOTE } from "@/lib/ceu-compliance";
import { MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { CERT_SCHEDULE_SELECT } from "@/lib/schedules";
import { getMemberExecutors } from "@/lib/assistant/member-tools";
import type { SupabaseClient } from "@supabase/supabase-js";

import AccountDashboardPage from "@/app/(portal)/account/page";
import AdminMemberPage from "@/app/(admin)/admin/members/[id]/page";

const ROOT = path.resolve(__dirname, "..");
const source = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// ── The sentences at issue ─────────────────────────────────────────────────

/** False whenever nobody could read the schedule table. */
const BLAMES_ABCAC = "ABCAC has not published the renewal requirement for your credential yet";
/** The replacement. Says what failed, blames nobody, names no target. */
const SAYS_UNREADABLE = "could not be loaded just now";
/** Any invented denominator. */
const INVENTS_A_TARGET = /\b(?:40|20|3)\b|not set/i;

/** A real PostgREST failure shape; its message must never reach a member. */
const PG_MESSAGE = "column cert_schedules.ceu_in_service_max does not exist";
const dbError = () => ({
  code: "42703",
  message: PG_MESSAGE,
  details: `Failing statement: select ${CERT_SCHEDULE_SELECT} from cert_schedules`,
  hint: null,
});
const DB_WORDS = /does not exist|Failing statement|42703|PGRST|relation "/i;

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE PURE DECISION. Every branch of the step, and no others.
// ═══════════════════════════════════════════════════════════════════════════

/** An active credential, so step 4 exists at all. */
const ACTIVE_CERT = { cert_type: "CAC", status: "active", expiration_date: "2027-06-30" };

/** Hours held constant across the product, so only the REQUIREMENT varies. */
const HOURS = 12;

function planInput(overrides: Partial<MemberPlanInput> = {}): MemberPlanInput {
  return {
    profileCompleteness: 100,
    accountStatus: "active",
    certifications: [ACTIVE_CERT],
    ceuCompliance: { compliant: false, remaining: null, requiredTotal: null, totalApproved: HOURS },
    missingDocuments: 0,
    asOf: new Date("2026-12-12T00:00:00Z"),
    ...overrides,
  };
}

function ceuStep(overrides: Partial<MemberPlanInput> = {}): PlanStep {
  const step = buildMemberPlan(planInput(overrides)).find((s) => s.id === "earn-ceus");
  if (!step) throw new Error("the earn-ceus step is missing from the plan");
  return step;
}

/**
 * The three requirement shapes a caller can hand the plan, named independently
 * of how member-plan.ts happens to branch on them. `compliant` follows
 * computeCompliance's own rule — "Unknown is never compliant" — so these are
 * the only three a real caller can produce.
 */
const REQUIREMENT_SHAPES = {
  /** `cert_schedules` gave no usable figure (unreadable OR unpublished). */
  noFigure: { compliant: false, remaining: null, requiredTotal: null, totalApproved: HOURS },
  /** A published figure the member has met. */
  met: { compliant: true, remaining: 0, requiredTotal: 40, totalApproved: HOURS },
  /** A published figure the member is short of. */
  short: { compliant: false, remaining: 28, requiredTotal: 40, totalApproved: HOURS },
} as const;

/** The three things a caller can say about whether the requirement was READ. */
const READABLE_FLAGS = [true, false, undefined] as const;

/**
 * THE FIXTURE TABLE. One row per state the step may be in, each written out
 * here rather than read off the source, with the sentence it must print and the
 * sentences it must not. Cross-checked against what the source actually
 * produces in both directions below.
 */
const EXPECTED = [
  {
    state: "unreadable",
    title: "Keep logging your CEU hours",
    detail: `You have ${HOURS} approved CEU hours on file. ${REQUIREMENT_UNAVAILABLE_PLAN_NOTE}`,
    status: "in_progress" as const,
  },
  {
    state: "unpublished",
    title: "Keep logging your CEU hours",
    detail: `You have ${HOURS} approved CEU hours on file. ${BLAMES_ABCAC}, so your hours are recorded but not scored.`,
    status: "in_progress" as const,
  },
  {
    state: "met",
    title: "CEU requirement met",
    detail: "You've completed your 40 required CEU hours.",
    status: "done" as const,
  },
  {
    state: "short",
    title: "Earn 28 more CEU hours",
    detail:
      `You have ${HOURS} of 40 required CEU hours. Log 28 more approved hours to stay compliant.`,
    status: "in_progress" as const,
  },
];

/** Which fixture row each (flag, shape) combination must land on. */
function expectedStateFor(
  readable: boolean | undefined,
  shape: keyof typeof REQUIREMENT_SHAPES,
): string {
  // A failed read outranks whatever the emptied data then implies — the same
  // precedence requirementClaim() gives "unavailable" in lib/ceu-compliance.
  if (readable === false) return "unreadable";
  return shape === "noFigure" ? "unpublished" : shape;
}

describe("the CEU step — every branch, enumerated from the inputs", () => {
  const combinations = READABLE_FLAGS.flatMap((readable) =>
    (Object.keys(REQUIREMENT_SHAPES) as Array<keyof typeof REQUIREMENT_SHAPES>).map((shape) => ({
      readable,
      shape,
      step: ceuStep({
        ceuCompliance: { ...REQUIREMENT_SHAPES[shape] },
        ...(readable === undefined ? {} : { ceuRequirementReadable: readable }),
      }),
    })),
  );

  it("the product itself is the size it claims to be", () => {
    // 3 readable flags × 3 requirement shapes. If either list is trimmed, the
    // sweeps below get shorter without failing, so the size is pinned here.
    expect(READABLE_FLAGS).toHaveLength(3);
    expect(Object.keys(REQUIREMENT_SHAPES)).toHaveLength(3);
    expect(combinations).toHaveLength(9);
    expect(EXPECTED).toHaveLength(4);
    expect(new Set(EXPECTED.map((e) => e.state)).size).toBe(4);
  });

  it("every combination lands on its fixture row, word for word", () => {
    for (const { readable, shape, step } of combinations) {
      const want = EXPECTED.find((e) => e.state === expectedStateFor(readable, shape));
      const where = `readable=${String(readable)} shape=${shape}`;
      expect(want, where).toBeDefined();
      expect(step.title, where).toBe(want!.title);
      expect(step.detail, where).toBe(want!.detail);
      expect(step.status, where).toBe(want!.status);
    }
  });

  it("and the step produces NOTHING the fixture table does not account for", () => {
    // The direction that catches a branch being ADDED, and a branch being
    // DELETED: the set of sentences the source can produce over these inputs is
    // compared with the set written out above, both ways.
    const produced = new Set(combinations.map((c) => c.step.detail));
    expect([...produced].sort()).toEqual([...new Set(EXPECTED.map((e) => e.detail))].sort());
    const titles = new Set(combinations.map((c) => c.step.title));
    expect([...titles].sort()).toEqual([...new Set(EXPECTED.map((e) => e.title))].sort());
    // Four details, three titles ("Keep logging your CEU hours" is the honest
    // title for an unreadable AND an unpublished requirement).
    expect(produced.size).toBe(4);
    expect(titles.size).toBe(3);
  });
});

describe("an unreadable requirement is never reported as an unpublished one", () => {
  const step = () => ceuStep({ ceuRequirementReadable: false });

  it("does not blame ABCAC", () => {
    expect(step().detail).not.toContain(BLAMES_ABCAC);
    expect(step().detail).not.toMatch(/has not published/i);
    expect(step().title).not.toMatch(/has not published/i);
  });

  it("says the requirement could not be loaded, and refuses the false reading by name", () => {
    expect(step().detail).toContain(SAYS_UNREADABLE);
    expect(step().detail).toContain("not a statement that ABCAC has published no requirement");
  });

  it("invents no target, and still states the member's own hours", () => {
    const detail = step().detail;
    expect(detail).toContain(`${HOURS} approved CEU hours on file`);
    // Strip the member's own figure; nothing numeric may be left.
    expect(detail.replace(`${HOURS}`, "")).not.toMatch(INVENTS_A_TARGET);
    expect(REQUIREMENT_UNAVAILABLE_PLAN_NOTE).not.toMatch(/\d/);
  });

  it("is never 'done', even if the emptied data claimed compliance", () => {
    // `compliant` cannot be true with a null requirement today; the step must
    // not depend on that staying so.
    const forced = ceuStep({
      ceuRequirementReadable: false,
      ceuCompliance: { compliant: true, remaining: 0, requiredTotal: 40, totalApproved: HOURS },
    });
    expect(forced.status).not.toBe("done");
    expect(forced.title).not.toContain("met");
    expect(forced.detail).toContain(SAYS_UNREADABLE);
  });

  it("names no figure even where the emptied data left one behind", () => {
    const forced = ceuStep({
      ceuRequirementReadable: false,
      ceuCompliance: { compliant: false, remaining: 28, requiredTotal: 40, totalApproved: HOURS },
    });
    expect(forced.title).not.toContain("28");
    expect(forced.detail).not.toContain("40");
  });
});

describe("the step keeps the sentences that are TRUE", () => {
  it("a requirement ABCAC really has not published still reads exactly that", () => {
    const step = ceuStep({ ceuRequirementReadable: true });
    expect(step.detail).toContain(BLAMES_ABCAC);
    expect(step.detail).not.toContain(SAYS_UNREADABLE);
  });

  it("the true sentence still exists in the source, once", () => {
    // Over-correcting — deleting the sentence rather than qualifying it — is
    // the other way to get this wrong, and it would pass every negative
    // assertion above.
    const text = source("src/lib/member-plan.ts");
    expect(text.split(BLAMES_ABCAC)).toHaveLength(2);
  });

  it("a published requirement the member has met still reads 'met'", () => {
    const step = ceuStep({ ceuCompliance: { ...REQUIREMENT_SHAPES.met } });
    expect(step.status).toBe("done");
    expect(step.title).toBe("CEU requirement met");
    expect(step.detail).toContain("40 required CEU hours");
  });

  it("a published requirement the member is short of still names the shortfall", () => {
    const step = ceuStep({ ceuCompliance: { ...REQUIREMENT_SHAPES.short } });
    expect(step.title).toBe("Earn 28 more CEU hours");
    expect(step.detail).toContain("Log 28 more approved hours");
  });

  it("a member with no logged hours is still 'to do' rather than 'in progress'", () => {
    for (const readable of READABLE_FLAGS) {
      const step = ceuStep({
        ceuCompliance: { ...REQUIREMENT_SHAPES.noFigure, totalApproved: 0 },
        ...(readable === undefined ? {} : { ceuRequirementReadable: readable }),
      });
      expect(step.status, `readable=${String(readable)}`).toBe("todo");
    }
  });
});

describe("the new input defaults to readable, so no existing caller changes meaning", () => {
  it("omitting it is identical to passing true, in every requirement shape", () => {
    for (const shape of Object.keys(REQUIREMENT_SHAPES) as Array<
      keyof typeof REQUIREMENT_SHAPES
    >) {
      const omitted = buildMemberPlan(planInput({ ceuCompliance: { ...REQUIREMENT_SHAPES[shape] } }));
      const explicit = buildMemberPlan(
        planInput({
          ceuCompliance: { ...REQUIREMENT_SHAPES[shape] },
          ceuRequirementReadable: true,
        }),
      );
      expect(omitted, shape).toEqual(explicit);
    }
  });

  it("but passing false is NOT identical — the flag has to do something", () => {
    const omitted = buildMemberPlan(planInput());
    const unreadable = buildMemberPlan(planInput({ ceuRequirementReadable: false }));
    expect(unreadable).not.toEqual(omitted);
    // …and only the one step differs: the flag must not disturb the rest of the
    // plan (profile, application, documents, renewal).
    const differing = unreadable.filter(
      (s, i) => JSON.stringify(s) !== JSON.stringify(omitted[i]),
    );
    expect(differing.map((s) => s.id)).toEqual(["earn-ceus"]);
  });

  it("no step is added or removed by it", () => {
    expect(buildMemberPlan(planInput({ ceuRequirementReadable: false })).map((s) => s.id)).toEqual(
      buildMemberPlan(planInput()).map((s) => s.id),
    );
  });

  it("and with no active credential the step does not exist at all, either way", () => {
    for (const readable of READABLE_FLAGS) {
      const steps = buildMemberPlan(
        planInput({
          certifications: [],
          accountStatus: "submitted",
          ...(readable === undefined ? {} : { ceuRequirementReadable: readable }),
        }),
      );
      expect(steps.map((s) => s.id), `readable=${String(readable)}`).not.toContain("earn-ceus");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE THREE SURFACES THE PLAN REACHES.
// ═══════════════════════════════════════════════════════════════════════════

/** Every string the returned element tree would print. */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

type MemberPage = (props: never) => Promise<unknown>;

function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
}

async function printedBy(
  page: MemberPage,
  resolve: (table: string, op: Op) => QueryResult,
): Promise<string> {
  active = client(resolve);
  return printedStrings(await page({} as never)).join("\u0000");
}

/** An active CAC whose 40/3/3 schedule ABCAC HAS published. */
const ACTIVE_CAC = {
  id: "00000000-0000-4000-8000-00000000003a",
  member_id: MEMBER_ID,
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  expiration_date: "2027-06-30",
  sync_enabled: false,
};

/** CPRS-A: the row exists with every CEU requirement NULL — genuinely unset. */
const CPRS_A_ROW = {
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

const CAC_ROW = {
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

const APPROVED_HOUR = {
  id: "00000000-0000-4000-8000-00000000003b",
  member_id: MEMBER_ID,
  course_name: "Synthetic course",
  provider: "Example Provider",
  hours: 4,
  category: "General",
  completion_date: "2026-01-15",
  status: "approved",
};

const PROFILE_ROW = { id: MEMBER_ID, first_name: "Fixture", last_name: "Member" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ── 2a. The member dashboard's "Your Next Steps" rail ──────────────────────

describe("/account — the Next Steps rail on an unreadable cert_schedules", () => {
  const unreadable = (table: string): QueryResult => {
    if (table === "cert_schedules") return { error: dbError() };
    if (table === "certifications") return { data: [ACTIVE_CAC] };
    if (table === "ceu_records") return { data: [APPROVED_HOUR] };
    if (table === "profiles") return { data: PROFILE_ROW };
    return {};
  };

  it("no longer tells the member ABCAC has not published their requirement", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, unreadable);
    expect(printed).not.toContain(BLAMES_ABCAC);
  });

  it("says the requirement could not be loaded instead", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, unreadable);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(printed).toContain("4 approved CEU hours on file");
  });

  it("leaks no Postgres text", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, unreadable);
    expect(printed).not.toContain(PG_MESSAGE);
    expect(printed).not.toMatch(DB_WORDS);
  });

  it("still renders the rest of the rail and the member's own hours", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, unreadable);
    expect(printed).toContain("Keep logging your CEU hours");
    expect(printed).toContain("Complete your profile");
  });
});

describe("/account keeps the rail's TRUE sentences", () => {
  it("an active holder of a genuinely unscheduled credential still reads it", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, (table) => {
      if (table === "cert_schedules") return { data: [CPRS_A_ROW] };
      if (table === "certifications") return { data: [{ ...ACTIVE_CAC, cert_type: "CPRS-A" }] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      if (table === "profiles") return { data: PROFILE_ROW };
      return {};
    });
    expect(printed).toContain(BLAMES_ABCAC);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
  });

  it("a published requirement still names the shortfall in the rail", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, (table) => {
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      if (table === "profiles") return { data: PROFILE_ROW };
      return {};
    });
    expect(printed).toContain("36 more CEU hours");
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(printed).not.toContain(BLAMES_ABCAC);
  });
});

// ── 2b. The staff console's mirror of the same rail ────────────────────────
//
// src/app/(admin)/admin/members/[id]/page.tsx reads every member surface
// through `safeList`, which returns [] for an empty table AND for a failed
// query — so it had no signal to pass. The cert_schedules read now goes
// through `safeListWithStatus`, which keeps the one bit `safeList` discards.

type AdminPage = (props: { params: { id: string } }) => Promise<unknown>;

async function printedByAdmin(
  resolve: (table: string, op: Op) => QueryResult,
): Promise<string> {
  active = client(resolve);
  return printedStrings(
    await (AdminMemberPage as AdminPage)({ params: { id: MEMBER_ID } }),
  ).join("\u0000");
}

const ADMIN_BASE = (table: string): QueryResult => {
  if (table === "profiles") return { data: PROFILE_ROW };
  if (table === "certifications") return { data: [ACTIVE_CAC] };
  if (table === "ceu_records") return { data: [APPROVED_HOUR] };
  return {};
};

describe("the staff console's plan mirror on an unreadable cert_schedules", () => {
  const unreadable = (table: string): QueryResult =>
    table === "cert_schedules" ? { error: dbError() } : ADMIN_BASE(table);

  it("no longer mirrors a sentence blaming ABCAC for a read this page failed", async () => {
    const printed = await printedByAdmin(unreadable);
    expect(printed).not.toContain(BLAMES_ABCAC);
  });

  it("mirrors the 'could not be loaded' step instead", async () => {
    const printed = await printedByAdmin(unreadable);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(printed).toContain("Keep logging your CEU hours");
  });

  it("leaks no Postgres text to the staff screen either", async () => {
    const printed = await printedByAdmin(unreadable);
    expect(printed).not.toContain(PG_MESSAGE);
    expect(printed).not.toMatch(DB_WORDS);
  });

  it("reads cert_schedules with its failure status rather than through safeList", () => {
    // The mechanism, not just the outcome: `safeList` returns [] for an empty
    // table AND for a failed query, so this page had no signal to pass. Every
    // OTHER read on it is still right to use `safeList` — a list it merely
    // renders reads as "No records" either way.
    const text = source("src/app/(admin)/admin/members/[id]/page.tsx");
    expect(text).toMatch(/safeListWithStatus\(\s*sb\s*\.from\("cert_schedules"\)/);
    expect(text).toContain("const schedulesUnavailable = schedulesRead.readFailed;");
    expect(text).not.toMatch(/safeList\(\s*sb\s*\.from\("cert_schedules"\)/);
  });
});

describe("the staff console keeps the mirror's TRUE sentence", () => {
  it("a genuinely unscheduled credential still reads as unpublished", async () => {
    const printed = await printedByAdmin((table) => {
      if (table === "cert_schedules") return { data: [CPRS_A_ROW] };
      if (table === "certifications") return { data: [{ ...ACTIVE_CAC, cert_type: "CPRS-A" }] };
      return ADMIN_BASE(table);
    });
    expect(printed).toContain(BLAMES_ABCAC);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
  });

  it("a published requirement still names the shortfall in the mirror", async () => {
    const printed = await printedByAdmin((table) =>
      table === "cert_schedules" ? { data: [CAC_ROW] } : ADMIN_BASE(table),
    );
    expect(printed).toContain("36 more CEU hours");
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(printed).not.toContain(BLAMES_ABCAC);
  });
});

// ── 2c. The member-facing assistant ───────────────────────────────────────
//
// `create_my_plan` renders the same steps as TEXT for the model to speak. A
// false sentence here is said to the member by a chatbot, with no banner beside
// it to contradict it.

/**
 * The assistant's own fake client (the shape tests/assistant-member-plan-tool
 * uses), extended so one table can be made to FAIL rather than come back empty.
 */
function assistantClient(fail: string | null): { sb: SupabaseClient; reads: string[] } {
  const reads: string[] = [];
  const rows: Record<string, unknown> = {
    profiles: {
      first_name: "Fixture",
      last_name: "Member",
      phone: "555-0100",
      address_line1: "1 Example Way",
      city: "Phoenix",
      state: "AZ",
      zip_code: "85001",
    },
    certifications: [{ cert_type: "CPRS-A", status: "active", expiration_date: "2027-06-30" }],
    ceu_records: [{ hours: 12, category: "General", status: "approved" }],
    applications: [{ status: "approved", submitted_at: "2026-01-01" }],
    cert_schedules: [CPRS_A_ROW],
  };

  function builder(table: string) {
    let head = false;
    const resolve = () => {
      if (table === fail) return { data: null, error: dbError() };
      if (table === "document_requests") {
        return head ? { data: null, count: 0, error: null } : { data: [], error: null };
      }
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

const assistantPlan = async (fail: string | null): Promise<string> => {
  const { sb } = assistantClient(fail);
  return String(await getMemberExecutors({ sb, uid: MEMBER_ID }).create_my_plan({}));
};

describe("the assistant's create_my_plan on an unreadable cert_schedules", () => {
  it("does not speak the sentence that blames ABCAC", async () => {
    const spoken = await assistantPlan("cert_schedules");
    expect(spoken).not.toContain(BLAMES_ABCAC);
    expect(spoken).not.toMatch(/has not published/i);
  });

  it("says the requirement could not be loaded, and names no target", async () => {
    const spoken = await assistantPlan("cert_schedules");
    expect(spoken).toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(spoken).toContain("12 approved CEU hours on file");
    expect(spoken).not.toMatch(/Earn \d+ more CEU/);
  });

  it("leaks no Postgres text to the model, which would repeat it", async () => {
    const spoken = await assistantPlan("cert_schedules");
    expect(spoken).not.toContain(PG_MESSAGE);
    expect(spoken).not.toMatch(DB_WORDS);
  });

  it("still returns the rest of the plan rather than failing the tool", async () => {
    const spoken = await assistantPlan("cert_schedules");
    expect(spoken).toContain("Your personalized certification plan");
    expect(spoken).toContain("Renew your certification");
  });
});

describe("the assistant keeps the sentence that is TRUE", () => {
  it("a genuinely unscheduled credential is still reported as unpublished", async () => {
    const spoken = await assistantPlan(null);
    expect(spoken).toContain(BLAMES_ABCAC);
    expect(spoken).not.toContain(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
  });

  it("and the two sibling tools still read the schedules after the shape change", async () => {
    const { sb } = assistantClient(null);
    const executors = getMemberExecutors({ sb, uid: MEMBER_ID });
    const ceuStatus = JSON.parse(String(await executors.get_my_ceu_status({}))) as {
      perCredential?: Array<{ credential: string }>;
    };
    expect(ceuStatus.perCredential?.[0]?.credential).toBe("CPRS-A");
    const renewals = String(await executors.get_my_renewals({}));
    expect(renewals).toContain("CPRS-A");
  });
});
