// ABCAC — the STAFF assistant's planner never reports an unreadable table as
// an empty record.
//
// ── The defect ──────────────────────────────────────────────────────────────
// `gather()` in src/lib/assistant/planning-tools.ts ran six reads and bound the
// error of exactly one of them. supabase-js RESOLVES a failed query
// (`{ data: null, error }`, nothing thrown — postgrest-js only throws under
// `throwOnError`, which this repo never sets), so the other five turned every
// failure into an empty table and all three tools stated the emptiness:
//
//   • summarize_member_status → "no active credentials", "no open
//     applications", "no documents on file", 0 approved CEU hours, and
//     `name: "Member"` from the `nameOf(null)` fallback — a complete account of
//     a member whose record could not in fact be read. Staff act on this
//     summary: it is what decides whether someone is chased for documents or
//     told they are clear.
//   • create_plan → a plan of steps the member may already have completed, or
//     missing the ones they owe.
//   • draft_message → both of the above, in a letter addressed to the member
//     over ABCAC's signature.
//
// `cert_schedules` was the one read already handled (#234/#236), and its
// truthful degraded form is deliberately UNCHANGED here: an unreadable renewal
// requirement still yields a plan, with the requirement claimed "unavailable"
// rather than blamed on ABCAC. Everything this change adds has to leave that
// alone, which is why it is pinned below in the true direction.
//
// ── What is pinned, in BOTH directions ──────────────────────────────────────
// Each failure is injected ONE TABLE AT A TIME and the fields that do NOT
// depend on it are asserted to survive, so a change that blanks a whole record
// whenever one read fails is caught. Every refusal has its twin: a member who
// genuinely holds no credential, owes no documents and has filed nothing still
// gets the empty lists and the zero figures they always did.
//
// Sibling suites: tests/assistant-read-failure-truth.test.ts (#234/#236),
// tests/assistant-member-record-truth.test.ts (the member-facing tools).
//
// Every id and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

import { blankComments } from "./helpers/supabase-queries";
import {
  getPlanningExecutors,
  PLANNER_RECORD_UNAVAILABLE_NOTE,
  type MemberStatusSummary,
} from "@/lib/assistant/planning-tools";

const MEMBER_ID = "00000000-0000-4000-8000-00000000d00d";

const DB_DETAIL = 'relation "public.documents" does not exist';
/** The part of that message that survives JSON escaping inside a log line. */
const DB_DETAIL_LOGGED = "does not exist";
const dbError = () => ({
  message: DB_DETAIL,
  details: "schema cache",
  hint: null,
  code: "42P01",
});

function fakeClient(rows: Record<string, unknown>, fail: readonly string[] = []) {
  function builder(table: string) {
    let head = false;
    const resolve = () => {
      if (fail.includes(table)) return { data: null, error: dbError(), count: null };
      if (head) return { data: null, count: 0, error: null };
      return { data: table in rows ? rows[table] : [], error: null };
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
  return { from: (table: string) => builder(table) } as unknown as SupabaseClient;
}

const PROFILE_ROW = {
  first_name: "Fixture",
  last_name: "Member",
  account_status: "approved",
  cert_status: "active",
};

const ACTIVE_CAC = {
  cert_type: "CAC",
  cert_number: "C-0002",
  status: "active",
  expiration_date: "2027-09-01",
  ic_rc_level: null,
};

const CAC_SCHEDULE = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  grace_period_days: 30,
  notes: null,
};

const HEALTHY: Record<string, unknown> = {
  profiles: PROFILE_ROW,
  certifications: [ACTIVE_CAC],
  ceu_records: [{ hours: 12, category: "General", status: "approved" }],
  documents: [{ document_type: "transcript", status: "approved" }],
  applications: [{ app_type: "initial", cert_type: "CAC", status: "submitted", submitted_at: "2025-05-05" }],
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

function executors(fail: readonly string[] = [], rows: Record<string, unknown> = HEALTHY) {
  const sb = fakeClient(rows, fail);
  return getPlanningExecutors({ sb, admin: sb });
}

const summary = async (
  fail: readonly string[] = [],
  rows: Record<string, unknown> = HEALTHY,
): Promise<MemberStatusSummary> =>
  JSON.parse(
    String(await executors(fail, rows).summarize_member_status({ member_id: MEMBER_ID })),
  ) as MemberStatusSummary;

const plan = async (
  fail: readonly string[] = [],
  rows: Record<string, unknown> = HEALTHY,
): Promise<Record<string, unknown>> =>
  JSON.parse(
    String(
      await executors(fail, rows).create_plan({ member_id: MEMBER_ID, goal: "renewal" }),
    ),
  ) as Record<string, unknown>;

const draft = async (
  fail: readonly string[] = [],
  goal?: string,
  rows: Record<string, unknown> = HEALTHY,
): Promise<Record<string, unknown>> =>
  JSON.parse(
    String(
      await executors(fail, rows).draft_message({
        member_id: MEMBER_ID,
        brief: "Checking in on your renewal.",
        ...(goal ? { include_plan_goal: goal } : {}),
      }),
    ),
  ) as Record<string, unknown>;

// ═══════════════════════════════════════════════════════════════════════════
// 1. summarize_member_status — one failure at a time
// ═══════════════════════════════════════════════════════════════════════════

describe("summarize_member_status says which tables did not answer", () => {
  it("carries an empty `unreadable` when every read answered", async () => {
    const out = await summary();
    expect(out.unreadable).toEqual([]);
  });

  it("names exactly the table that failed", async () => {
    for (const table of ["profiles", "certifications", "ceu_records", "documents", "applications"]) {
      const out = await summary([table]);
      expect(out.unreadable, table).toEqual([table]);
    }
  });

  it("an unreadable profiles leaves the name null — never the 'Member' placeholder", async () => {
    const out = await summary(["profiles"]);
    expect(out.name).toBeNull();
    expect(out.name).not.toBe("Member");
    expect(out.account_status).toBeNull();
    expect(out.cert_status).toBeNull();
  });

  it("an unreadable certifications nulls the credentials and the score, not the empty list of a non-holder", async () => {
    const out = await summary(["certifications"]);
    expect(out.active_credentials).toBeNull();
    expect(out.active_credentials).not.toEqual([]);
    expect(out.pending_credentials).toBeNull();
    expect(out.ceu).toBeNull();
    expect(out.ceu_requirement_claim).toBe("unavailable");
  });

  it("an unreadable ceu_records nulls the ceu block rather than reporting 0 approved hours", async () => {
    const out = await summary(["ceu_records"]);
    expect(out.ceu).toBeNull();
    expect(out.ceu_requirement_claim).toBe("unavailable");
  });

  it("an unreadable documents nulls the document counts, not 'none on file'", async () => {
    const out = await summary(["documents"]);
    expect(out.documents).toBeNull();
  });

  it("an unreadable applications nulls the application list, not 'nothing open'", async () => {
    const out = await summary(["applications"]);
    expect(out.open_applications).toBeNull();
  });

  it("and nulls NOTHING that its own read answered — every direction", async () => {
    const survives: Record<string, Array<keyof MemberStatusSummary>> = {
      profiles: ["active_credentials", "open_applications", "documents", "ceu"],
      certifications: ["name", "open_applications", "documents"],
      ceu_records: ["name", "active_credentials", "open_applications", "documents"],
      documents: ["name", "active_credentials", "open_applications", "ceu"],
      applications: ["name", "active_credentials", "documents", "ceu"],
    };
    for (const [failed, keys] of Object.entries(survives)) {
      const out = await summary([failed]);
      for (const key of keys) {
        expect(out[key], `${failed} failed → ${String(key)}`).not.toBeNull();
      }
    }
  });

  it("leaks no Postgres text, which the model would read out to staff", async () => {
    const out = await summary(["profiles", "certifications", "ceu_records", "documents", "applications"]);
    expect(JSON.stringify(out)).not.toContain(DB_DETAIL);
    expect(JSON.stringify(out)).not.toContain("42P01");
  });

  it("but logs each failed read server-side, once", async () => {
    await summary(["documents", "applications"]);
    const joined = errorLog.join("\n");
    expect(joined).toContain("documents read failed");
    expect(joined).toContain("applications read failed");
    expect(joined).not.toContain("profiles read failed");
    expect(joined).toContain(DB_DETAIL_LOGGED);
  });
});

describe("summarize_member_status keeps every TRUE answer it gave", () => {
  it("a healthy record is reported in full", async () => {
    const out = await summary();
    expect(out.name).toBe("Fixture Member");
    expect(out.account_status).toBe("approved");
    expect(out.active_credentials).toHaveLength(1);
    expect(out.pending_credentials).toBe(0);
    expect(out.open_applications).toHaveLength(1);
    expect(out.documents).toEqual({ total: 1, pending: 0, approved: 1, rejected: 0 });
    expect(out.ceu?.totalApproved).toBe(12);
    expect(out.ceu_requirement_claim).toBe("published");
  });

  it("TRUE DIRECTION: a member who genuinely holds and owes nothing still gets the empty record", async () => {
    const out = await summary([], {
      ...HEALTHY,
      certifications: [],
      ceu_records: [],
      documents: [],
      applications: [],
    });
    expect(out.unreadable).toEqual([]);
    expect(out.active_credentials).toEqual([]);
    expect(out.pending_credentials).toBe(0);
    expect(out.open_applications).toEqual([]);
    expect(out.documents).toEqual({ total: 0, pending: 0, approved: 0, rejected: 0 });
    expect(out.ceu?.totalApproved).toBe(0);
    expect(out.ceu_requirement_claim).not.toBe("unavailable");
  });

  it("TRUE DIRECTION: a profiles row that genuinely does not exist still reads as the old fallback, with nothing unreadable", async () => {
    const out = await summary([], { ...HEALTHY, profiles: null });
    expect(out.unreadable).toEqual([]);
    expect(out.name).toBe("Member");
  });

  it("TRUE DIRECTION: an unreadable cert_schedules still claims 'unavailable' and keeps the hours", async () => {
    const out = await summary(["cert_schedules"]);
    expect(out.unreadable).toEqual([]);
    expect(out.ceu_requirement_claim).toBe("unavailable");
    expect(out.ceu?.totalApproved).toBe(12);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. create_plan
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The keys a real plan carries. A refusal must carry none of them — the test
 * cannot look for words like "document", because the refusal legitimately
 * names the unreadable table.
 */
const PLAN_KEYS = ["steps", "note_for_member", "ceu_requirement_claim", "title", "detail"];

describe("create_plan refuses rather than plan on a record that did not answer", () => {
  const BLOCKERS = ["certifications", "ceu_records", "documents", "applications"] as const;

  it("refuses for each of the four reads its steps rest on", async () => {
    for (const table of BLOCKERS) {
      const out = await plan([table]);
      expect(out.plan_unavailable, table).toBe(true);
      expect(out.unreadable, table).toEqual([table]);
      expect(out.note, table).toBe(PLANNER_RECORD_UNAVAILABLE_NOTE);
    }
  });

  it("and carries none of a plan's own fields, so there is nothing to narrate as a step", async () => {
    for (const table of BLOCKERS) {
      const out = await plan([table]);
      for (const key of PLAN_KEYS) {
        expect(out[key], `${table}/${key}`).toBeUndefined();
      }
      // Exactly three keys: the flag, the tables, the sentence.
      expect(Object.keys(out).sort(), table).toEqual(["note", "plan_unavailable", "unreadable"]);
    }
  });

  it("a real plan DOES carry those fields, so the check above is not vacuous", async () => {
    const out = await plan();
    const present = PLAN_KEYS.filter((key) => out[key] !== undefined);
    expect(present.length).toBeGreaterThan(0);
  });

  it("names every blocked table when more than one failed", async () => {
    const out = await plan(["certifications", "documents"]);
    expect(out.unreadable).toEqual(["certifications", "documents"]);
  });

  it("TRUE DIRECTION: an unreadable profiles does NOT block it — the plan names no profile field", async () => {
    const out = await plan(["profiles"]);
    expect(out.plan_unavailable).toBeUndefined();
    expect(Array.isArray(out.steps)).toBe(true);
  });

  it("TRUE DIRECTION: an unreadable cert_schedules is still #234's degraded plan, not this refusal", async () => {
    const out = await plan(["cert_schedules"]);
    expect(out.plan_unavailable).toBeUndefined();
    expect(Array.isArray(out.steps)).toBe(true);
    expect(out.ceu_requirement_claim).toBe("unavailable");
    expect(JSON.stringify(out)).not.toContain("has not set");
  });

  it("TRUE DIRECTION: a healthy record still produces the plan it always did", async () => {
    const out = await plan();
    expect(out.plan_unavailable).toBeUndefined();
    expect((out.steps as unknown[]).length).toBeGreaterThan(0);
  });

  it("leaks no Postgres text on a refusal", async () => {
    expect(JSON.stringify(await plan(["documents"]))).not.toContain(DB_DETAIL);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. draft_message — addressed to the member, over ABCAC's signature
// ═══════════════════════════════════════════════════════════════════════════

describe("draft_message never writes to a member from a record it could not read", () => {
  it("refuses when the name itself is unreadable, even with no plan requested", async () => {
    const out = await draft(["profiles"]);
    expect(out.draft_unavailable).toBe(true);
    expect(out.unreadable).toEqual(["profiles"]);
    expect(out.note).toBe(PLANNER_RECORD_UNAVAILABLE_NOTE);
    expect(JSON.stringify(out)).not.toContain("Dear Member");
  });

  it("refuses when a REQUESTED plan rests on a table that did not answer", async () => {
    for (const table of ["certifications", "ceu_records", "documents", "applications"]) {
      const out = await draft([table], "renewal");
      expect(out.draft_unavailable, table).toBe(true);
      expect(out.unreadable, table).toEqual([table]);
    }
  });

  it("TRUE DIRECTION: with no plan requested, a table the letter never mentions does not block it", async () => {
    const out = await draft(["documents"]);
    expect(out.draft_unavailable).toBeUndefined();
    expect(String(out.draft)).toContain("Fixture Member");
  });

  it("TRUE DIRECTION: a healthy record still drafts, with the plan woven in", async () => {
    const out = await draft([], "renewal");
    expect(out.draft_unavailable).toBeUndefined();
    expect(out.draft_only).toBe(true);
    expect(String(out.draft)).toContain("Fixture Member");
  });

  it("TRUE DIRECTION: an unreadable cert_schedules still drafts, without blaming ABCAC", async () => {
    const out = await draft(["cert_schedules"], "renewal");
    expect(out.draft_unavailable).toBeUndefined();
    expect(String(out.draft)).not.toContain("has not set");
    expect(String(out.draft)).not.toContain("has not published");
  });

  it("stays a draft on every path — it is never sent from here", async () => {
    expect((await draft(["profiles"])).draft_only).toBe(true);
    expect((await draft([], "renewal")).draft_only).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE SOURCE — asserted against comment-blanked text
// ═══════════════════════════════════════════════════════════════════════════

const SOURCE = blankComments(
  readFileSync(path.join(process.cwd(), "src/lib/assistant/planning-tools.ts"), "utf8"),
);

describe("the source keeps no read whose error is discarded", () => {
  it("gather() destructures the read results, not their `data` alone", () => {
    expect(SOURCE).not.toContain("const { data: profile },");
    expect(SOURCE).not.toContain("const { data } = await sb");
    expect(SOURCE).toContain("profileRead.error");
  });

  it("the refusal sentence exists exactly once, so there is one wording to review", () => {
    expect(SOURCE.split("PLANNER_RECORD_UNAVAILABLE_NOTE =")).toHaveLength(2);
  });

  it("the requirement claim still rests on the hours and the credential, not the schedule alone", () => {
    expect(SOURCE).toContain("scheduleReadFailed || record.ceusReadFailed || record.certsReadFailed");
  });
});
