// ABCAC — the staff console's application stage, and the history behind it,
// never say more than the reads they were built from support.
//
// ── What was added, and the two lies it could have told ─────────────────────
// The member has had a stage view since the portal shipped: a three-rung
// timeline on src/app/(portal)/account/applications/page.tsx driven by a local
// `STEPS` tuple and a local `stageIndex(status)`. The staff console had a
// dropdown containing the word `under_review` and nothing else — no stages, no
// record of who moved the application or when. So the administrator on the
// phone and the member reading their own screen were not looking at the same
// thing.
//
// The ladder and the index now live in src/lib/application-stages.ts and both
// surfaces import them. The member page's markup is untouched; group 2 pins
// that, because "reuse the stage logic" is worthless if the member's screen
// changes as a side effect.
//
// Two lies the staff side could tell, and both are of the shape this repo has
// already been bitten by several times — supabase-js RESOLVES a failed query,
// so `const { data } = await …` discards the error, `data` is null, and an
// enclosing try/catch never fires:
//
//   1. STAGE ZERO ON NOTHING. `stageIndex(null)` is 0 and
//      `stageIndex("anything_else")` is 0, because the member page's switch
//      ends `default: return 0`. Rendered on the console that is a confident
//      "Submitted" — the claim that a packet is sitting in ABCAC's review
//      queue — printed from a read that returned nothing. `applications.status`
//      is `TEXT DEFAULT 'submitted'` with no NOT NULL (001_initial_schema.sql)
//      and migration 058's CHECK cannot reject NULL (`NULL IN (...)` is NULL,
//      not FALSE), so a NULL status is storable and this is not hypothetical.
//   2. AN EMPTY HISTORY MEANING THREE DIFFERENT THINGS. `admin_audit_log`
//      really does record application status changes — app-status-control.tsx
//      inserts `action: "application_status"`, `target_id: <application>`,
//      `details: { status }` — so no migration is needed to source one. But an
//      empty result has three causes that call for three different reactions:
//        • the read FAILED (reload before acting);
//        • the read was HIDDEN — migration 064 gives admin_audit_log no staff
//          SELECT policy, deliberately, and RLS filters rows WITHOUT raising an
//          error, so the limited-staff tier gets a successful read of zero rows
//          that is indistinguishable from an empty log (ask an administrator);
//        • the log genuinely holds no entry for this application (which is
//          still not proof nobody moved it: a member's own submission is never
//          audited, and the audit insert is best-effort).
//
// ── Both directions, everywhere ─────────────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every guard below has a twin that fails if the guard OVER-fires: a readable
// known status must still be placed on the ladder and must print neither fault
// note; a readable empty log must still be reported as empty to a reader who
// may read it; a reader who may read the log must not be told it is hidden.
//
// ── The harness trap this file is built to avoid ────────────────────────────
// Eleven test files in this suite share a `printedStrings` walker that, on
// reaching an element with `props`, walks the PROPS and returns. It never calls
// `element.type(element.props)`, so it never sees a single thing a child
// component renders, and a whole-page `not.toContain(...)` written with it
// passes while the page prints the string in full. Everything whole-page here
// uses `deepPrintedStrings`, modelled on the one in
// tests/admin-progress-panel-requirement-truth.test.ts, which CALLS a function
// component inside a try/catch and degrades to the props walk on a throw.
// Group 0 proves this file's walker is not blind: it reaches a sentence that
// exists only inside a child component, and the shallow walker does not.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// pages are async server components and the panels are plain functions, all
// invoked as the plain functions they are, and the returned element trees are
// walked for the strings they would print.
//
// Every id, name, email and timestamp below is synthetic. No real member data
// appears anywhere in this file.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments, extractQueries } from "./helpers/supabase-queries";

const VIEWER_ID = "00000000-0000-4000-8000-00000000a001";
const APP_ID = "00000000-0000-4000-8000-00000000b001";
const APP_ID_2 = "00000000-0000-4000-8000-00000000b002";
const MEMBER_ID = "00000000-0000-4000-8000-00000000c001";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? VIEWER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

vi.mock("@/lib/auth/current-user", () => ({
  requireUserId: async () => VIEWER_ID,
  optionalUserId: () => VIEWER_ID,
}));

import {
  APPLICATION_AUDIT_TARGET_TABLE,
  APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
  APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
  APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
  APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
  APPLICATION_STAGES,
  APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE,
  APPLICATION_STAGE_UNREADABLE_STAFF_NOTE,
  APPLICATION_STATUSES,
  APPLICATION_STATUS_AUDIT_ACTION,
  applicationHistoryTruncatedNote,
  applicationStageLabel,
  applicationStagePosition,
  applicationStageView,
  isKnownApplicationStatus,
  stageIndex,
} from "@/lib/application-stages";
import {
  REQUIREMENT_UNAVAILABLE_NOTE,
  REQUIREMENT_UNAVAILABLE_STAFF_NOTE,
} from "@/lib/ceu-compliance";
import {
  ApplicationStageHistory,
  entryStatus,
  entryStatusLabel,
  type ApplicationStatusAuditEntry,
} from "@/components/admin/application-stage-history";
import { ApplicationStageTrail } from "@/components/admin/application-stage-trail";

import AdminApplications from "@/app/(admin)/admin/applications/page";
import MemberApplicationsPage from "@/app/(portal)/account/applications/page";

const ROOT = path.resolve(__dirname, "..");
const ADMIN_PAGE_FILE = "src/app/(admin)/admin/applications/page.tsx";
const MEMBER_PAGE_FILE = "src/app/(portal)/account/applications/page.tsx";
const LIB_FILE = "src/lib/application-stages.ts";
const TRAIL_FILE = "src/components/admin/application-stage-trail.tsx";
const HISTORY_FILE = "src/components/admin/application-stage-history.tsx";

const rawSource = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
/**
 * Source with comments blanked, offsets preserved.
 *
 * Every source assertion in this file runs over this, because the new comments
 * QUOTE the strings being asserted on — they name "Submitted", "stage zero" and
 * `default: return 0` in order to explain why those are not printed — and a
 * source assertion that passes against a comment proves nothing.
 */
const source = (rel: string) => blankComments(rawSource(rel));

// ── The walkers ────────────────────────────────────────────────────────────

/** The shallow walker the rest of the suite shares. Kept ONLY to prove it blind. */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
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

/**
 * `printedStrings`, plus the one thing it cannot do: RENDER a child component.
 *
 * An element whose `type` is a function is CALLED and its output walked. Client
 * components that use hooks throw when called outside a renderer; those degrade
 * to the props walk, which is exactly what the shallow walker would have done,
 * so this is never weaker than the shallow one.
 */
function deepPrintedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) deepPrintedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node !== "object") return out;

  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.props && typeof element.type === "function") {
    try {
      const rendered = (element.type as (p: unknown) => unknown)(element.props);
      return deepPrintedStrings(rendered, out, depth + 1);
    } catch {
      for (const value of Object.values(element.props)) {
        deepPrintedStrings(value, out, depth + 1);
      }
      return out;
    }
  }
  if (element.props) {
    for (const value of Object.values(element.props)) deepPrintedStrings(value, out, depth + 1);
    return out;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value !== "function") deepPrintedStrings(value, out, depth + 1);
  }
  return out;
}

/** What a reader SEES: adjacent text joined, whitespace collapsed. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const collapsed = (node: unknown) => norm(printedStrings(node).join(""));
const deepCollapsed = (node: unknown) => norm(deepPrintedStrings(node).join(""));

// ── Fixtures ───────────────────────────────────────────────────────────────

/** One synthetic row of `applications` with its profile embed. */
function appRow(overrides: Record<string, unknown> = {}) {
  return {
    id: APP_ID,
    member_id: MEMBER_ID,
    app_type: "renewal",
    cert_type: "LISAC",
    status: "under_review",
    submitted_at: "2026-02-03T17:00:00Z",
    reviewed_at: null,
    est_completion: null,
    admin_notes: null,
    member_notes: null,
    signature_name: null,
    testing_request_id: null,
    profiles: { first_name: "Testcase", last_name: "Fixture", email: "fixture@example.invalid" },
    ...overrides,
  };
}

/** One synthetic `admin_audit_log` row as the page's select returns it. */
function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-00000000d001",
    admin_id: VIEWER_ID,
    actor_type: "human",
    action: APPLICATION_STATUS_AUDIT_ACTION,
    target_table: APPLICATION_AUDIT_TARGET_TABLE,
    target_id: APP_ID,
    details: { status: "under_review" },
    created_at: "2026-02-04T18:30:00Z",
    profiles: { first_name: "Reviewer", last_name: "Nine", email: "reviewer9@example.invalid" },
    ...overrides,
  };
}

interface Scenario {
  apps?: QueryResult;
  audit?: QueryResult;
  viewer?: QueryResult;
}

/**
 * Install a fake client for the admin page.
 *
 * Keyed on table name, so each of the page's reads can be given its own
 * `{ data, error, count }` — including the two that matter: `admin_audit_log`
 * (the history) and `profiles` (the viewer's role).
 */
function installAdmin(scenario: Scenario = {}) {
  const apps: QueryResult = scenario.apps ?? { data: [appRow()], error: null, count: 1 };
  const audit: QueryResult = scenario.audit ?? { data: [], error: null, count: 0 };
  const viewer: QueryResult =
    scenario.viewer ?? { data: { portal_role: "admin" }, error: null };

  const resultFor = (table: string, _op: Op): QueryResult => {
    switch (table) {
      case "applications":
        return apps;
      case "admin_audit_log":
        return audit;
      case "profiles":
        return viewer;
      case "payment_submissions":
      case "certifications":
      case "testing_requests":
        return { data: [], error: null };
      default:
        return { data: [], error: null };
    }
  };
  active = makeClient({ id: VIEWER_ID }, resultFor);
  return active;
}

const renderAdmin = async () =>
  (await AdminApplications({ searchParams: Promise.resolve({}) })) as unknown;

// ───────────────────────────────────────────────────────────────────────────
// GROUP 0 — the harness is not blind
// ───────────────────────────────────────────────────────────────────────────

describe("0 — this file's walker sees what a CHILD component renders", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("reaches a sentence that exists only inside a child, where the shallow walker does not", async () => {
    // A status outside the five: the stage trail prints the unplaceable note,
    // and nothing in the PAGE's own markup or props contains that sentence —
    // it exists only inside <ApplicationStageTrail>.
    installAdmin({ apps: { data: [appRow({ status: null })], error: null, count: 1 } });
    const tree = await renderAdmin();

    expect(deepCollapsed(tree)).toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
    // The blindness, demonstrated rather than asserted about. If this ever
    // starts passing, the shallow walker has gained the ability to render
    // children and the paragraph above this file's walkers is out of date.
    expect(collapsed(tree)).not.toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
  });

  it("also reaches the history note a child renders, which the shallow walker misses", async () => {
    installAdmin({ viewer: { data: { portal_role: "staff" }, error: null } });
    const tree = await renderAdmin();

    expect(deepCollapsed(tree)).toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
    expect(collapsed(tree)).not.toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
  });

  it("degrades to the props walk on a child that throws, instead of losing the tree", () => {
    const Throws = () => {
      throw new Error("hooks outside a renderer");
    };
    const tree = React.createElement(
      "div",
      null,
      React.createElement(Throws as unknown as React.FC, {
        label: "prop-only-text",
      } as never),
    );
    // The child cannot be rendered, so its props are walked — never nothing.
    expect(deepCollapsed(tree)).toContain("prop-only-text");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 1 — the shared module, as pure functions
// ───────────────────────────────────────────────────────────────────────────

describe("1 — src/lib/application-stages.ts", () => {
  it("holds the member's ladder, in the member's order", () => {
    expect([...APPLICATION_STAGES]).toEqual(["Submitted", "Under Review", "Approved"]);
  });

  it("names exactly the five statuses migration 058's CHECK permits", () => {
    expect([...APPLICATION_STATUSES]).toEqual([
      "draft",
      "submitted",
      "under_review",
      "approved",
      "rejected",
    ]);
    const check = rawSource("supabase/migrations/058_align_check_constraints_and_invoice_numbers.sql");
    const clause = /applications_status_check[\s\S]*?CHECK \(status IN \(([^)]*)\)\)/.exec(check);
    expect(clause).not.toBeNull();
    const fromSql = clause![1]
      .split(",")
      .map((part) => part.trim().replace(/^'|'$/g, ""))
      .filter(Boolean);
    // Derived from the migration, not restated: a sixth status added there
    // without being added here fails this.
    expect(fromSql.sort()).toEqual([...APPLICATION_STATUSES].sort());
  });

  it("stageIndex is the member page's switch, default included", () => {
    // The original, written out here so a change to the shared one is visible
    // as a difference rather than as a silently-updated expectation.
    const original = (status: string | null): number => {
      switch (status) {
        case "submitted":
          return 0;
        case "under_review":
          return 1;
        case "approved":
          return 2;
        default:
          return 0;
      }
    };
    for (const status of [...APPLICATION_STATUSES, null, "", "weird", "APPROVED"]) {
      expect(stageIndex(status as string | null)).toBe(original(status as string | null));
    }
  });

  it("isKnownApplicationStatus accepts the five and nothing else", () => {
    for (const status of APPLICATION_STATUSES) expect(isKnownApplicationStatus(status)).toBe(true);
    for (const other of [null, undefined, "", "Approved", "APPROVED", "pending", 1, {}, []]) {
      expect(isKnownApplicationStatus(other)).toBe(false);
    }
  });

  describe("applicationStageView", () => {
    it("places the three ladder statuses, and says which rung", () => {
      expect(applicationStageView("submitted")).toEqual({ kind: "steps", index: 0, complete: false });
      expect(applicationStageView("under_review")).toEqual({ kind: "steps", index: 1, complete: false });
      expect(applicationStageView("approved")).toEqual({ kind: "steps", index: 2, complete: true });
    });

    it("keeps draft and rejected off the ladder, each as itself", () => {
      expect(applicationStageView("draft")).toEqual({ kind: "draft" });
      expect(applicationStageView("rejected")).toEqual({ kind: "rejected" });
    });

    it("refuses to place a status it does not know — NULL included", () => {
      expect(applicationStageView(null)).toEqual({ kind: "unplaceable", status: null });
      expect(applicationStageView(undefined)).toEqual({ kind: "unplaceable", status: null });
      expect(applicationStageView("in_committee")).toEqual({
        kind: "unplaceable",
        status: "in_committee",
      });
    });

    it("reports a failed read as unreadable, and that beats every other branch", () => {
      // The caller holds the error; a failed read leaves `status` null, which is
      // why `readFailed` cannot be inferred here and must win when passed.
      expect(applicationStageView(null, { readFailed: true })).toEqual({ kind: "unreadable" });
      expect(applicationStageView("approved", { readFailed: true })).toEqual({ kind: "unreadable" });
      expect(applicationStageView("draft", { readFailed: true })).toEqual({ kind: "unreadable" });
    });

    it("does NOT report a successful read as unreadable — the guard must not over-fire", () => {
      for (const status of APPLICATION_STATUSES) {
        expect(applicationStageView(status).kind).not.toBe("unreadable");
        expect(applicationStageView(status, { readFailed: false }).kind).not.toBe("unreadable");
        expect(applicationStageView(status, {}).kind).not.toBe("unreadable");
      }
    });

    it("never answers `steps` for anything off the ladder", () => {
      for (const status of [null, undefined, "", "draft", "rejected", "nonsense"]) {
        expect(applicationStageView(status as string | null).kind).not.toBe("steps");
      }
    });
  });

  it("applicationStageLabel / applicationStagePosition label only the ladder", () => {
    expect(applicationStageLabel("submitted")).toBe("Submitted");
    expect(applicationStageLabel("under_review")).toBe("Under Review");
    expect(applicationStageLabel("approved")).toBe("Approved");
    expect(applicationStagePosition("under_review")).toBe("2 of 3");
    expect(applicationStagePosition("approved")).toBe("3 of 3");
    for (const off of ["draft", "rejected", null, "nonsense"]) {
      expect(applicationStageLabel(off)).toBeNull();
      expect(applicationStagePosition(off)).toBeNull();
    }
  });

  it("applicationHistoryTruncatedNote states both numbers and denies loss", () => {
    const note = applicationHistoryTruncatedNote(1000, 1750);
    expect(note).toContain("1000");
    expect(note).toContain("1750");
    expect(note).toContain("not missing");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 2 — the member page renders exactly what it rendered before
// ───────────────────────────────────────────────────────────────────────────

describe("2 — the member's own timeline is unchanged", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("imports the ladder and the index rather than keeping its own copies", () => {
    const src = source(MEMBER_PAGE_FILE);
    expect(src).toContain('from "@/lib/application-stages"');
    expect(src).toContain("APPLICATION_STAGES");
    // The duplicate definitions are gone: a second tuple and a second switch
    // are exactly what drifts apart.
    expect(src).not.toMatch(/const STEPS = \[/);
    expect(src).not.toMatch(/function stageIndex\s*\(/);
  });

  it("the admin console does not keep a second copy either", () => {
    for (const file of [ADMIN_PAGE_FILE, TRAIL_FILE]) {
      const src = source(file);
      expect(src).not.toMatch(/function stageIndex\s*\(/);
      expect(src).not.toMatch(/\[\s*"Submitted"\s*,\s*"Under Review"/);
    }
    // The trail reads the ladder from the shared module.
    expect(source(TRAIL_FILE)).toContain("APPLICATION_STAGES");
  });

  async function renderMember(status: string | null, adminNotes: string | null = null) {
    active = makeClient({ id: MEMBER_ID }, (table) => {
      if (table === "applications") {
        return {
          data: [
            {
              id: APP_ID,
              app_type: "renewal",
              cert_type: "LISAC",
              status,
              submitted_at: "2026-02-03T17:00:00Z",
              reviewed_at: null,
              est_completion: null,
              admin_notes: adminNotes,
            },
          ],
          error: null,
        };
      }
      if (table === "documents") return { data: null, error: null, count: 2 };
      return { data: [], error: null };
    });
    return (await MemberApplicationsPage()) as unknown;
  }

  it("still prints all three rungs, in order, for a submitted application", async () => {
    const text = deepCollapsed(await renderMember("submitted"));
    for (const label of APPLICATION_STAGES) expect(text).toContain(label);
    expect(text.indexOf("Submitted")).toBeLessThan(text.indexOf("Under Review"));
    expect(text.indexOf("Under Review")).toBeLessThan(text.indexOf("Approved"));
  });

  it("still prints its own draft sentence, unchanged", async () => {
    const text = deepCollapsed(await renderMember("draft"));
    expect(text).toContain(
      "Draft — not yet submitted to ABCAC. Continue the application to finish and submit it.",
    );
  });

  it("sends a rejected member to the note only when there IS one (defect D10)", async () => {
    // This test used to pin "Not approved — see reviewer notes below." as the
    // member page's unchanged sentence, and it was unchanged — it was also
    // wrong whenever `admin_notes` is null, which is every rejection nobody
    // typed a reason into. The note under "Note from ABCAC" IS `admin_notes`,
    // so the banner's wording now follows it. The ladder, the draft sentence
    // and everything else this group pins are still untouched.
    const withNote = deepCollapsed(await renderMember("rejected", "Hours short for 2026."));
    expect(withNote).toContain("Not approved — read the note from ABCAC below.");
    expect(withNote).toContain("Note from ABCAC");
    expect(withNote).toContain("Hours short for 2026.");

    const withoutNote = deepCollapsed(await renderMember("rejected"));
    expect(withoutNote).toContain(
      "Not approved — no reason has been added here. Use Messages to ask ABCAC why.",
    );
    expect(withoutNote).not.toContain("read the note from ABCAC below");
    expect(withoutNote).not.toContain("Note from ABCAC");
  });

  it("shows the member NONE of the staff fault copy", async () => {
    for (const status of [...APPLICATION_STATUSES, null]) {
      const text = deepCollapsed(await renderMember(status as string | null));
      for (const note of [
        APPLICATION_STAGE_UNREADABLE_STAFF_NOTE,
        APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE,
        APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
        APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
        APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
        APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
      ]) {
        expect(text).not.toContain(norm(note));
      }
    }
  });

  it("keeps rendering the ladder for a NULL status, as it always did", async () => {
    // Deliberately NOT changed to the console's refusal. This page shows one
    // person their own single application and has always folded an unknown
    // status onto the first rung; the console is where that is a claim staff
    // would act on. Pinned so a later sweep cannot change it by accident.
    const text = deepCollapsed(await renderMember(null));
    expect(text).toContain("Submitted");
    expect(text).not.toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 3 — the stage trail component
// ───────────────────────────────────────────────────────────────────────────

describe("3 — ApplicationStageTrail", () => {
  const trail = (props: { status: string | null; readFailed?: boolean }) =>
    deepCollapsed(ApplicationStageTrail(props));

  it("places a readable ladder status on the ladder", () => {
    const text = trail({ status: "under_review" });
    for (const label of APPLICATION_STAGES) expect(text).toContain(label);
  });

  it("says the stage could not be READ, and does not say stage one", () => {
    const text = trail({ status: null, readFailed: true });
    expect(text).toContain(norm(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE));
    expect(text).toContain("Stage could not be read");
    // The lie: a trail with the first rung lit and the word under it.
    expect(text).not.toContain("Under Review");
    expect(text).not.toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
  });

  it("says a status it does not know cannot be placed, and does not say stage one", () => {
    for (const status of [null, "in_committee", ""]) {
      const text = trail({ status });
      expect(text).toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
      expect(text).toContain("Stage not recognised");
      expect(text).not.toContain("Under Review");
      expect(text).not.toContain(norm(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE));
    }
  });

  it("does NOT print either fault note for any of the five real statuses", () => {
    // The over-fire twin. A trail that refuses to place `approved` is as broken
    // as one that places NULL.
    for (const status of APPLICATION_STATUSES) {
      const text = trail({ status });
      expect(text).not.toContain(norm(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE));
      expect(text).not.toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
      expect(text).not.toContain("could not be read");
    }
  });

  it("keeps draft and rejected off the ladder without calling either a fault", () => {
    const draft = trail({ status: "draft" });
    expect(draft).toContain("Draft — not yet submitted to ABCAC.");
    expect(draft).not.toContain("Under Review");

    const rejected = trail({ status: "rejected" });
    expect(rejected).toContain("Not approved");
    expect(rejected).not.toContain("Under Review");
  });

  it("marks an approved application complete, not merely current", () => {
    // `complete` is what lights every rung; a regression to `current` would
    // leave an approved application showing two of three done.
    expect(applicationStageView("approved")).toEqual({ kind: "steps", index: 2, complete: true });
    expect(trail({ status: "approved" })).toContain("Approved");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 4 — the history component
// ───────────────────────────────────────────────────────────────────────────

describe("4 — ApplicationStageHistory", () => {
  const history = (props: Parameters<typeof ApplicationStageHistory>[0]) =>
    deepCollapsed(ApplicationStageHistory(props));

  const ALL_HISTORY_NOTES = [
    APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
    APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
    APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
    APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
  ];

  /** Exactly one of the four notes is printed, and it is the expected one. */
  function onlyNote(text: string, expected: string) {
    expect(text).toContain(norm(expected));
    for (const other of ALL_HISTORY_NOTES) {
      if (other === expected) continue;
      expect(text).not.toContain(norm(other));
    }
  }

  it("names who moved it, to what, and when", () => {
    const text = history({
      entries: [auditRow() as ApplicationStatusAuditEntry],
      viewerCanReadAudit: true,
    });
    expect(text).toContain("Under Review");
    expect(text).toContain("Reviewer Nine");
    // Through @/lib/format, in ABCAC's zone — never toLocaleDateString.
    expect(text).toContain("Feb 4, 2026");
    for (const note of ALL_HISTORY_NOTES) expect(text).not.toContain(norm(note));
  });

  it("prints a row whose admin profile is gone without blanking the entry", () => {
    const text = history({
      entries: [
        auditRow({ profiles: null, admin_id: VIEWER_ID, actor_type: "human" }) as ApplicationStatusAuditEntry,
      ],
      viewerCanReadAudit: true,
    });
    expect(text).toContain("Admin (profile unavailable)");
    expect(text).toContain("Under Review");
  });

  it("refuses to read a missing details.status as a move to the first stage", () => {
    const text = history({
      entries: [auditRow({ details: {} }) as ApplicationStatusAuditEntry],
      viewerCanReadAudit: true,
    });
    expect(text).toContain("status not recorded in this entry");
    expect(text).not.toContain("Submitted");
  });

  it("prints an unknown recorded status as itself, not as a stage", () => {
    const text = history({
      entries: [auditRow({ details: { status: "in_committee" } }) as ApplicationStatusAuditEntry],
      viewerCanReadAudit: true,
    });
    expect(text).toContain("in committee");
    expect(text).not.toContain("Submitted");
  });

  it("a FAILED read says so, and never that the log is empty or hidden", () => {
    onlyNote(
      history({ entries: [], readFailed: true, viewerCanReadAudit: true }),
      APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
    );
    // readFailed wins even when the viewer cannot read the log anyway.
    onlyNote(
      history({ entries: [], readFailed: true, viewerCanReadAudit: false }),
      APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
    );
  });

  it("a HIDDEN log says so, and never that no entry is recorded", () => {
    // Migration 064: no staff SELECT policy, RLS filters rather than errors.
    onlyNote(
      history({ entries: [], viewerCanReadAudit: false }),
      APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
    );
  });

  it("a TRUNCATED window says so, and never that no entry is recorded", () => {
    onlyNote(
      history({ entries: [], viewerCanReadAudit: true, historyIncomplete: true }),
      APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
    );
  });

  it("a genuinely empty log IS reported as empty — refusing to is its own bug", () => {
    // The over-fire twin for all three guards above. A reviewer who cannot tell
    // "no entry" from "not checked" is no better off than one who is lied to.
    onlyNote(
      history({ entries: [], viewerCanReadAudit: true }),
      APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
    );
    onlyNote(
      history({ entries: [], readFailed: false, viewerCanReadAudit: true, historyIncomplete: false }),
      APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
    );
  });

  it("prints NO empty-state note at all when there are entries", () => {
    // The over-fire twin for the empty branch itself: a note beside a listed
    // history would contradict the list next to it.
    for (const flags of [
      { viewerCanReadAudit: true },
      { viewerCanReadAudit: false },
      { viewerCanReadAudit: true, historyIncomplete: true },
    ]) {
      const text = history({ entries: [auditRow() as ApplicationStatusAuditEntry], ...flags });
      for (const note of ALL_HISTORY_NOTES) expect(text).not.toContain(norm(note));
    }
  });

  it("entryStatus / entryStatusLabel read details.status and nothing else", () => {
    expect(entryStatus(auditRow() as ApplicationStatusAuditEntry)).toBe("under_review");
    expect(entryStatus(auditRow({ details: null }) as ApplicationStatusAuditEntry)).toBeNull();
    expect(entryStatus(auditRow({ details: { status: "" } }) as ApplicationStatusAuditEntry)).toBeNull();
    expect(entryStatus(auditRow({ details: { status: 3 } }) as ApplicationStatusAuditEntry)).toBeNull();
    expect(entryStatusLabel(auditRow({ details: { status: "approved" } }) as ApplicationStatusAuditEntry)).toBe(
      "Approved",
    );
    expect(entryStatusLabel(auditRow({ details: null }) as ApplicationStatusAuditEntry)).toBe(
      "status not recorded in this entry",
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 5 — the whole staff page, deep-walked
// ───────────────────────────────────────────────────────────────────────────

describe("5 — /admin/applications, whole screen", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows the member's stages for a readable application, and no fault copy", async () => {
    installAdmin();
    const text = deepCollapsed(await renderAdmin());
    for (const label of APPLICATION_STAGES) expect(text).toContain(label);
    for (const note of [
      APPLICATION_STAGE_UNREADABLE_STAFF_NOTE,
      APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE,
      APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
      APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
      APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
    ]) {
      expect(text).not.toContain(norm(note));
    }
  });

  it("names the admin and the time when the audit log has an entry", async () => {
    installAdmin({ audit: { data: [auditRow()], error: null, count: 1 } });
    const text = deepCollapsed(await renderAdmin());
    expect(text).toContain("Reviewer Nine");
    expect(text).toContain("Feb 4, 2026");
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
  });

  it("a FAILED history read says so — it does not render as 'no entry recorded'", async () => {
    installAdmin({
      audit: { data: null, error: { message: "permission denied for table admin_audit_log" } },
    });
    const text = deepCollapsed(await renderAdmin());
    expect(text).toContain(norm(APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE));
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
    expect(text).not.toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
  });

  it("leaks no Postgres text onto the screen when the history read fails", async () => {
    installAdmin({
      audit: { data: null, error: { message: "permission denied for table admin_audit_log" } },
    });
    const text = deepCollapsed(await renderAdmin());
    expect(text).not.toContain("permission denied");
    expect(text).not.toContain("admin_audit_log");
  });

  it("a limited-staff viewer is told the log is hidden, not that it is empty", async () => {
    installAdmin({ viewer: { data: { portal_role: "staff" }, error: null } });
    const text = deepCollapsed(await renderAdmin());
    expect(text).toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
  });

  it("a viewer whose ROLE could not be read is told the log is hidden, not that it is empty", async () => {
    // The unknown case must fall the safe way: claiming an empty log to someone
    // it is merely hidden from is the lie that matters here.
    installAdmin({ viewer: { data: null, error: { message: "boom" } } });
    const text = deepCollapsed(await renderAdmin());
    expect(text).toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
  });

  it("an admin viewer with a readable, genuinely empty log IS told it is empty", async () => {
    // The over-fire twin: the two guards above must not swallow a true absence.
    for (const role of ["admin", "superadmin"]) {
      installAdmin({ viewer: { data: { portal_role: role }, error: null } });
      const text = deepCollapsed(await renderAdmin());
      expect(text).toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
      expect(text).not.toContain(norm(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE));
    }
  });

  it("a status outside the five is refused a stage, never shown as 'Submitted'", async () => {
    // One row only, so a ladder label from a sibling row cannot satisfy this.
    for (const status of [null, "in_committee"]) {
      installAdmin({ apps: { data: [appRow({ status })], error: null, count: 1 } });
      const text = deepCollapsed(await renderAdmin());
      expect(text).toContain(norm(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE));
      // "Submitted" is also the Submitted COLUMN heading on this page, so the
      // ladder is pinned by the rung labels that only it prints.
      expect(text).not.toContain("Under Review");
      expect(text).not.toContain("Approved");
    }
  });

  it("a truncated history window changes the empty-state sentence and says so once", async () => {
    installAdmin({
      // Two applications, one entry read, a count that says more exist.
      apps: { data: [appRow(), appRow({ id: APP_ID_2 })], error: null, count: 2 },
      audit: { data: [auditRow()], error: null, count: 4000 },
    });
    const text = deepCollapsed(await renderAdmin());
    // The row with no entry says its history may be outside the window.
    expect(text).toContain(norm(APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE));
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
    // And the page says so once, above the table.
    expect(text).toContain(norm(applicationHistoryTruncatedNote(1, 4000)));
  });

  it("does NOT claim truncation when the whole window was read", async () => {
    installAdmin({ audit: { data: [auditRow()], error: null, count: 1 } });
    const text = deepCollapsed(await renderAdmin());
    expect(text).not.toContain("most recent audit entries of");
    expect(text).not.toContain(norm(APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE));
  });

  it("a FAILED applications read still renders no stage and no history at all", async () => {
    // adminListWindow already binds this one: the page renders the load
    // sentence and no rows, so no stage can be invented for a row it does not
    // have. Pinned here because that is what makes `readFailed` false at the
    // trail's call site on this page.
    installAdmin({ apps: { data: null, error: { message: "nope" } } });
    const text = deepCollapsed(await renderAdmin());
    expect(text).not.toContain("Under Review");
    expect(text).not.toContain(norm(APPLICATION_HISTORY_EMPTY_STAFF_NOTE));
    expect(text).not.toContain("No applications.");
    expect(text).toContain("not a statement that there are no records");
  });

  it("asks the audit log only for this page's applications, bounded and counted", async () => {
    const client = installAdmin();
    await renderAdmin();
    const auditCalls = client.callsFor("admin_audit_log", "select");
    expect(auditCalls).toHaveLength(1);
    const filters = auditCalls[0].filters;
    expect(filters).toEqual(
      expect.arrayContaining([
        { col: "target_table", val: APPLICATION_AUDIT_TARGET_TABLE },
        { col: "action", val: APPLICATION_STATUS_AUDIT_ACTION },
        { col: "target_id", val: [APP_ID] },
      ]),
    );
  });

  it("does not read the audit log at all when there are no rows to read it for", async () => {
    const client = installAdmin({ apps: { data: [], error: null, count: 0 } });
    await renderAdmin();
    expect(client.callsFor("admin_audit_log")).toHaveLength(0);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 6 — the copy itself
// ───────────────────────────────────────────────────────────────────────────

describe("6 — the staff sentences", () => {
  const ALL = {
    APPLICATION_STAGE_UNREADABLE_STAFF_NOTE,
    APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE,
    APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE,
    APPLICATION_HISTORY_HIDDEN_STAFF_NOTE,
    APPLICATION_HISTORY_EMPTY_STAFF_NOTE,
    APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE,
  };

  it("are all distinct — a shared sentence cannot tell two faults apart", () => {
    const values = Object.values(ALL);
    expect(new Set(values).size).toBe(values.length);
  });

  it("speak to staff about the member, never to the member about their own record", () => {
    // The rule the CEU notes follow: the member notes say "your credential",
    // "your logged hours", and printed in the console they would read as claims
    // about the staff member's OWN credential. So no note may attach the second
    // person to a record.
    //
    // "with your access" in the hidden-log note is not that: it is about this
    // staff member's permissions, which is exactly whose they are. Banning the
    // word outright would force that sentence into a worse phrasing, so the ban
    // is on the possessive-over-a-record shape.
    for (const [name, note] of Object.entries(ALL)) {
      expect(note, name).not.toMatch(
        /\byour (credential|certification|certificate|renewal|application|hours|requirement|record|member|status|stage)\b/i,
      );
      expect(note, name).not.toMatch(/\byou've\b/i);
      expect(note, name).not.toMatch(/\bthis member's own\b/i);
    }
    // And the only second person anywhere is the one sentence that earns it.
    for (const [name, note] of Object.entries(ALL)) {
      if (note === APPLICATION_HISTORY_HIDDEN_STAFF_NOTE) continue;
      expect(note, name).not.toMatch(/\byour\b/i);
    }
    expect(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE).toContain("your access");
  });

  it("are not the CEU notes wearing a different name", () => {
    for (const note of Object.values(ALL)) {
      expect(note).not.toBe(REQUIREMENT_UNAVAILABLE_STAFF_NOTE);
      expect(note).not.toBe(REQUIREMENT_UNAVAILABLE_NOTE);
    }
  });

  it("each refuse the specific false reading they exist for", () => {
    // Stage zero, by both of its names.
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/not a statement that/i);
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/draft/i);
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/not been submitted/i);
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/first stage/i);

    expect(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE).toMatch(/not a statement that/i);
    expect(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE).toMatch(/draft/i);

    // "Nothing has happened to this application."
    expect(APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE).toMatch(/not a statement that nobody/i);
    expect(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE).toMatch(/not a statement that nobody/i);
    expect(APPLICATION_HISTORY_INCOMPLETE_STAFF_NOTE).toMatch(/not a statement that nobody/i);
  });

  it("each refuse the ACTION the false reading would lead to", () => {
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/do not change its status/i);
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/do not tell the member/i);
    expect(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE).toMatch(/do not tell the member/i);
    expect(APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE).toMatch(/do not re-decide/i);
    expect(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE).toMatch(/ask an abcac administrator/i);
  });

  it("the two READ-failure notes tell the reader to reload; the others do not", () => {
    expect(APPLICATION_STAGE_UNREADABLE_STAFF_NOTE).toMatch(/reload/i);
    expect(APPLICATION_HISTORY_UNREADABLE_STAFF_NOTE).toMatch(/reload/i);
    // Nothing transient about these three, so "reload in a moment" would be
    // advice that never works.
    expect(APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE).not.toMatch(/reload/i);
    expect(APPLICATION_HISTORY_HIDDEN_STAFF_NOTE).not.toMatch(/reload/i);
    expect(APPLICATION_HISTORY_EMPTY_STAFF_NOTE).not.toMatch(/reload/i);
  });

  it("the empty-log sentence states the absence AND refuses the inference", () => {
    // Both halves matter. Dropping the first makes staff unable to tell "no
    // entry" from "not checked"; dropping the second lets them conclude the
    // status was never changed by hand, which the log cannot support.
    expect(APPLICATION_HISTORY_EMPTY_STAFF_NOTE).toMatch(/no staff status change is recorded/i);
    expect(APPLICATION_HISTORY_EMPTY_STAFF_NOTE).toMatch(/not proof/i);
    expect(APPLICATION_HISTORY_EMPTY_STAFF_NOTE).toMatch(/submission is never recorded/i);
    expect(APPLICATION_HISTORY_EMPTY_STAFF_NOTE).toMatch(/failed to write/i);
  });

  it("none of them quotes a stage, which is the figure the failed read was for", () => {
    for (const [name, note] of Object.entries(ALL)) {
      expect(note, name).not.toMatch(/Under Review/);
      expect(note, name).not.toMatch(/\bstage [123]\b/i);
      expect(note, name).not.toMatch(/\b[123] of 3\b/);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// GROUP 7 — the page's own source, so the shape cannot quietly regress
// ───────────────────────────────────────────────────────────────────────────

describe("7 — the admin page's reads, as written", () => {
  const auditChain = () => {
    const chains = extractQueries(path.join(ROOT, ADMIN_PAGE_FILE), source(ADMIN_PAGE_FILE)).filter(
      (q) => q.table === "admin_audit_log",
    );
    expect(chains).toHaveLength(1);
    return chains[0].text;
  };

  it("binds the history read's error instead of discarding it", () => {
    // `const { data } = await …` is the swallow. adminReadError keeps the bit.
    expect(source(ADMIN_PAGE_FILE)).toMatch(/adminReadError\(\s*historyResult/);
    expect(auditChain()).not.toMatch(/const \{ data(:[^}]*)? \} =/);
  });

  it("bounds and counts the history read", () => {
    const chain = auditChain();
    expect(chain).toMatch(/\.limit\(\s*HISTORY_READ_LIMIT\s*\)/);
    expect(chain).toMatch(/count:\s*"exact"/);
    expect(chain).toMatch(/\.order\(\s*"created_at"/);
  });

  it("keeps the draft filter and adds NO app_type filter", () => {
    // The list deliberately hides drafts and deliberately shows cert-sync rows.
    // The spelling of the draft filter moved: `.neq("status", "draft")` is NULL,
    // not TRUE, for a row whose status is unset, so PostgREST dropped that row
    // from the staff list while the member portal treated the same row as
    // submitted. The filter is now the shared `.or(…)` expression — see
    // APPLICATIONS_NOT_DRAFT_OR in src/lib/application-stages.ts. The invariant
    // this test guards is unchanged: drafts stay hidden, and no app_type filter
    // is ever added.
    const chains = extractQueries(path.join(ROOT, ADMIN_PAGE_FILE), source(ADMIN_PAGE_FILE)).filter(
      (q) => q.table === "applications",
    );
    expect(chains).toHaveLength(1);
    expect(chains[0].text).toMatch(/\.or\(\s*APPLICATIONS_NOT_DRAFT_OR\s*\)/);
    // And it must still be a draft filter, not a filter that lost its subject.
    expect(source(ADMIN_PAGE_FILE)).toContain("APPLICATIONS_NOT_DRAFT_OR");
    expect(chains[0].text).not.toMatch(/\.(eq|in|neq)\(\s*"app_type"/);
  });

  it("decides the viewer's audit access from isAdminRole, failing closed", () => {
    const src = source(ADMIN_PAGE_FILE);
    expect(src).toMatch(/!viewerRoleResult\.error\s*&&\s*isAdminRole\(/);
    // isStaffRole would let the limited-staff tier through, which is the whole
    // bug: that tier has no SELECT policy on admin_audit_log.
    expect(src).not.toContain("isStaffRole");
  });

  it("never calls toLocaleDateString in any of the new files", () => {
    for (const file of [ADMIN_PAGE_FILE, TRAIL_FILE, HISTORY_FILE, LIB_FILE]) {
      expect(source(file)).not.toContain("toLocaleDateString");
      expect(source(file)).not.toContain("toLocaleString");
    }
  });

  it("renders every timestamp through @/lib/format", () => {
    expect(source(HISTORY_FILE)).toContain('from "@/lib/format"');
  });

  it("the two panels are plain functions, so the deep walker can render them", () => {
    // A hook here would make the component throw under deepPrintedStrings, the
    // walker would silently fall back to reading props, and every whole-screen
    // absence assertion in group 5 would stop covering these files.
    for (const file of [TRAIL_FILE, HISTORY_FILE]) {
      const src = source(file);
      expect(src).not.toContain('"use client"');
      expect(src).not.toMatch(/\buse(State|Effect|Router|Context|Memo|Ref)\b/);
    }
  });
});
