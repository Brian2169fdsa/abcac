// ABCAC — the staff cockpit's "Progress snapshot" must not report a failed
// `cert_schedules` read as a requirement ABCAC never published.
//
// ── The defect ──────────────────────────────────────────────────────────────
// PR #236 fixed the "Continuing Education (CEUs)" card on
// src/app/(admin)/admin/members/[id]/page.tsx and swept nothing else on that
// page. src/components/admin/member-progress-panel.tsx, rendered ~160 lines
// ABOVE the card, printed the same false claim from the same failed read:
//
//   • CEU tile value:     "0 / not set hrs"      (requirementLabel(null))
//   • CEU tile sub-label: "Requirement not set by ABCAC"
//   • three breakdown denominators: "Ethics 2 / not set", …
//
// The component took `certs`, `compliance`, `applications` and had no
// read-failure input at all, while `const schedulesUnavailable =
// schedulesRead.readFailed;` already sat ~200 lines above its one call site.
// So on a failed read the one page said, within a single screen:
//
//   • CEU card (PR #236):      amber "Could not be loaded" + the staff note
//   • this panel, just above:  "Requirement not set by ABCAC", "0 / not set"
//
// Two answers to one question is worse than one wrong answer, because the
// reader cannot tell which to believe — and here staff can ACT on the wrong
// one, by retyping a schedule row that is already correct.
//
// This is live. supabase-js RESOLVES a failed query (`{ data: null, error }`,
// nothing thrown), so an unreadable table arrives as an empty one and
// `computeCompliance` reports status "unknown" with null requirements —
// byte-for-byte what a credential ABCAC really has not scheduled looks like.
// Migration 066 adds three of the columns `CERT_SCHEDULE_SELECT` asks for and
// is unapplied in production, so that read fails on every request today
// (src/lib/ceu-compliance.ts, "The fourth state").
//
// ── What is pinned, in BOTH directions ──────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every group has a twin. A requirement ABCAC genuinely has not published — a
// NULL-valued schedule row, AND an EMPTY-but-readable table, which is the case
// `safeList` could never tell from a failure — must still read "Requirement
// not set by ABCAC" and still read "not set" in every denominator. A published
// requirement must still be scored. Staff rely on both.
//
// ── Three test-design traps this file is built to avoid ─────────────────────
// 1. A JSX-SPLIT SENTENCE. The tile's `value` is a template string but its
//    `sub` is a ternary of separate children, and the breakdown spans is
//    `{n} /{" "}` + `{denominator}`. A harness that joins printed strings on a
//    separator — `printedStrings(node).join("\u0000")`, as
//    tests/member-plan-requirement-truth.test.ts does — CANNOT see a sentence
//    React received as three children, so `not.toContain(SENTENCE)` passes for
//    a panel printing it in full. Everything here runs through `collapsed()`,
//    and group 0 proves `collapsed()` catches a deliberately split sentence
//    while the separator-joined form does not.
// 2. A SOURCE-TEXT ASSERTION PASSING AGAINST THIS FIX'S OWN COMMENTS. The
//    panel's and the page's new comments quote the very strings asserted on —
//    they name "not set" and "Requirement not set by ABCAC" in order to explain
//    why they are not printed. Every source assertion therefore runs over
//    `blankComments()`, which blanks comments while preserving byte offsets.
// 3. VACUITY. The denominator group iterates CEU_FIGURES — a fixture table
//    written out here, not read off the component — cross-checked against the
//    source in BOTH directions and pinned by length, so narrowing the set of
//    figures in the panel cannot merely shorten the loop.
//
// ── And the trap specific to the whole-page assertions ──────────────────────
// `printedStrings` does NOT invoke child components: for an element whose
// `type` is `MemberProgressPanel` it walks the PROPS and stops. That is
// precisely why tests/admin-member-requirement-truth.test.ts can assert
// `not.toContain("Requirement not set")` over the whole page and pass while
// the panel printed it. Group 5 therefore uses `deepCollapsed()`, which
// RENDERS plain function components, and group 5a proves it reaches text that
// exists only inside the panel while the shallow walker does not.
//
// Node environment, no jsdom, no react-testing-library (project rule): the
// panel is a plain function and the page an async server component, both
// invoked as the plain functions they are, and the returned element tree is
// walked for the strings it would print.
//
// Every id, figure and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The page is compiled with the classic JSX runtime and carries no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const MEMBER_ID = "00000000-0000-4000-8000-0000000000c1";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import {
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNSET_LABEL,
  type ComplianceResult,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT } from "@/lib/schedules";
import { MemberProgressPanel } from "@/components/admin/member-progress-panel";

import AdminMemberPage from "@/app/(admin)/admin/members/[id]/page";

const ROOT = path.resolve(__dirname, "..");
const PANEL_FILE = "src/components/admin/member-progress-panel.tsx";
const PAGE_FILE = "src/app/(admin)/admin/members/[id]/page.tsx";
const panelSource = () => blankComments(readFileSync(path.join(ROOT, PANEL_FILE), "utf8"));
const pageSource = () => blankComments(readFileSync(path.join(ROOT, PAGE_FILE), "utf8"));

// ── The strings at issue ────────────────────────────────────────────────────

/** The panel's claim about ABCAC's configuration. Correct ONLY when the read succeeded. */
const BLAMES_ABCAC = "Requirement not set by ABCAC";
/** Text that exists only inside the panel — used to prove the deep walker reaches it. */
const PANEL_ONLY = "Progress snapshot";
/** An em dash denominator: no figure here, and no claim about why. */
const DASH = "—";

/** A real PostgREST failure shape; its text must never reach a staff screen. */
const PG_MESSAGE = "column cert_schedules.ceu_in_service_max does not exist";
const dbError = () => ({
  code: "42703",
  message: PG_MESSAGE,
  details: `Failing statement: select ${CERT_SCHEDULE_SELECT} from cert_schedules`,
  hint: null,
});
const DB_WORDS = /does not exist|Failing statement|42703|PGRST|relation "/i;

// ── Text extraction ─────────────────────────────────────────────────────────

/**
 * Every string the returned element tree would print, props included — and
 * NOT descending into child components, exactly like the walker in
 * tests/admin-member-requirement-truth.test.ts and
 * tests/member-agent-panel-requirement-truth.test.ts.
 */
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

/**
 * `printedStrings`, plus the one thing it cannot do: RENDER a child component.
 *
 * Whole-page assertions are the point of this file — a fix that corrects the
 * panel while some third printer on the page keeps the claim is the same bug
 * again — and they are worthless against a walker that stops at
 * `<MemberProgressPanel …/>` and reads its props. So an element whose `type`
 * is a function is CALLED and its output walked.
 *
 * Client components that use hooks throw when called outside a renderer; those
 * fall back to the props walk, which is what the shallow walker would have done
 * anyway, so the deep walker is never weaker than the shallow one. The panel
 * under test is a plain function with no hooks, and group 5a pins that the deep
 * walker really does reach inside it.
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
      // Hooks outside a renderer, or anything else: degrade to the props walk.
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

/**
 * What a reader SEES: adjacent text nodes concatenated, then every run of
 * whitespace collapsed to one space. This is the form in which a JSX-split
 * sentence is still a sentence.
 */
function collapsed(node: unknown): string {
  return printedStrings(node).join("").replace(/\s+/g, " ").trim();
}

/** `collapsed`, through the child-rendering walker. */
function deepCollapsed(node: unknown): string {
  return deepPrintedStrings(node).join("").replace(/\s+/g, " ").trim();
}

/** The separator-joined form, kept ONLY to prove it is blind to the split. */
function separatorJoined(node: unknown): string {
  return printedStrings(node).join("\u0000");
}

// ── Fixtures ────────────────────────────────────────────────────────────────

function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
}

type AdminPage = (props: { params: { id: string } }) => Promise<unknown>;

async function renderAdmin(resolve: (table: string, op: Op) => QueryResult): Promise<unknown> {
  active = client(resolve);
  return (AdminMemberPage as AdminPage)({ params: { id: MEMBER_ID } });
}

const PROFILE_ROW = { id: MEMBER_ID, first_name: "Fixture", last_name: "Member" };

const ACTIVE_CERT = {
  id: "00000000-0000-4000-8000-0000000000c2",
  member_id: MEMBER_ID,
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  expiration_date: "2027-06-30",
  sync_enabled: false,
};

/**
 * Four DISTINCT published figures, none equal to any earned figure below, so no
 * denominator can be confused with a numerator or with another figure.
 */
const PUBLISHED_ROW = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 41,
  ceu_ethics_required: 5,
  ceu_cultural_required: 7,
  ceu_clinical_supervision_required: 9,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

/**
 * THE OVER-FIRING FIXTURE. The row is THERE and the read SUCCEEDED; every CEU
 * figure in it is NULL, which is ABCAC genuinely not having published one.
 * Downstream this is byte-for-byte the shape a failed read produces, which is
 * the whole reason the panel could not tell them apart.
 */
const UNSET_ROW = {
  ...PUBLISHED_ROW,
  ceu_total_required: null,
  ceu_ethics_required: null,
  ceu_cultural_required: null,
  ceu_clinical_supervision_required: null,
  ceu_requirements_confirmed: false,
};

const CEU_RECORDS = [
  { hours: 11, category: "General" },
  { hours: 2, category: "Ethics" },
  { hours: 4, category: "Cultural Diversity" },
  { hours: 6, category: "Clinical Supervision" },
].map((r, i) => ({
  id: `00000000-0000-4000-8000-0000000000d${i}`,
  member_id: MEMBER_ID,
  course_name: `Synthetic course ${i}`,
  provider: "Example Provider",
  completion_date: "2026-01-15",
  status: "approved",
  ...r,
}));

const BASE = (table: string): QueryResult => {
  if (table === "profiles") return { data: PROFILE_ROW };
  if (table === "certifications") return { data: [ACTIVE_CERT] };
  if (table === "ceu_records") return { data: CEU_RECORDS };
  return {};
};

/** The read FAILED. */
const unreadable = (table: string): QueryResult =>
  table === "cert_schedules" ? { error: dbError() } : BASE(table);
/** The row exists, read fine, and ABCAC has set no figures in it. */
const unsetRow = (table: string): QueryResult =>
  table === "cert_schedules" ? { data: [UNSET_ROW] } : BASE(table);
/** The table read fine and is EMPTY — no row for this credential at all. */
const emptyTable = (table: string): QueryResult =>
  table === "cert_schedules" ? { data: [] } : BASE(table);
/** A real, published requirement. */
const published = (table: string): QueryResult =>
  table === "cert_schedules" ? { data: [PUBLISHED_ROW] } : BASE(table);

/**
 * THE FIXTURE TABLE. One row per CEU figure the PANEL prints, written out here
 * rather than read off the component, with the hours the fixtures above produce
 * and the requirement PUBLISHED_ROW carries. Cross-checked against the panel
 * source in both directions, and pinned by length, in group 4.
 */
const CEU_FIGURES = [
  { tile: "CEU progress", field: "requiredTotal", earned: 23, required: 41 },
  { tile: "Ethics", field: "requiredEthics", earned: 2, required: 5 },
  { tile: "Cultural Diversity", field: "requiredCultural", earned: 4, required: 7 },
  { tile: "Clinical Supervision", field: "requiredClinicalSupervision", earned: 6, required: 9 },
] as const;

// ── Panel-level compliance fixtures ─────────────────────────────────────────

function compliance(overrides: Partial<ComplianceResult> = {}): ComplianceResult {
  return {
    totalApproved: 23,
    ethics: 2,
    cultural: 4,
    clinicalSupervision: 6,
    inService: 0,
    inServiceExcluded: 0,
    requiredTotal: 41,
    requiredEthics: 5,
    requiredCultural: 7,
    requiredClinicalSupervision: 9,
    inServiceMax: null,
    remaining: 18,
    ethicsRemaining: 3,
    culturalRemaining: 3,
    clinicalSupervisionRemaining: 3,
    percent: 56,
    compliant: false,
    status: "behind",
    requirementsConfirmed: true,
    unknownRequirements: [],
    ...overrides,
  };
}

/** The shape an unreadable — or an unscheduled — cert_schedules produces. */
const LOOKS_UNSCHEDULED = compliance({
  requiredTotal: null,
  requiredEthics: null,
  requiredCultural: null,
  requiredClinicalSupervision: null,
  remaining: null,
  ethicsRemaining: null,
  culturalRemaining: null,
  clinicalSupervisionRemaining: null,
  percent: null,
  compliant: false,
  status: "unknown",
  requirementsConfirmed: false,
  unknownRequirements: ["total hours", "ethics hours", "cultural diversity hours"],
});

const PANEL_CERTS = [{ cert_type: "CAC", status: "active", expiration_date: "2027-06-30" }];

function panel(args: { ceu: ComplianceResult; readable?: boolean; omitProp?: boolean }) {
  const props = {
    certs: PANEL_CERTS,
    compliance: args.ceu,
    applications: [],
    ...(args.omitProp ? {} : { requirementReadable: args.readable ?? true }),
  };
  return MemberProgressPanel(props as Parameters<typeof MemberProgressPanel>[0]);
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ═══════════════════════════════════════════════════════════════════════════
// 0. THE HARNESS ITSELF. Without this the rest is decoration.
// ═══════════════════════════════════════════════════════════════════════════

describe("the normalizer can see a sentence JSX split across text nodes", () => {
  // Built the way the panel builds its breakdown: `{n} /{" "}` + a wrapped
  // expression, so React receives several children.
  const split = React.createElement(
    "span",
    { className: "mt-2 text-xs text-muted" },
    "Requirement not",
    " set",
    " by\n              ABCAC",
  );

  it("collapsed() finds it", () => {
    expect(collapsed(split)).toContain(BLAMES_ABCAC);
  });

  it("the separator-joined form DOES NOT — which is how such a claim slips through", () => {
    // If this ever starts passing, the separator harness became safe and this
    // file's premise needs revisiting. Until then it documents a real blind
    // spot in the sibling suite rather than asserting a bug.
    expect(separatorJoined(split)).not.toContain(BLAMES_ABCAC);
  });

  it("collapses runs of whitespace rather than deleting them", () => {
    // A normalizer that stripped whitespace entirely would match across word
    // boundaries and report sentences nobody printed.
    expect(collapsed(React.createElement("p", null, "not   set\n\n  by"))).toBe("not set by");
    expect(collapsed(React.createElement("p", null, "not ", "set"))).toBe("not set");
  });

  it("walks props, so a className is visible to these tests", () => {
    expect(collapsed(split)).toContain("text-muted");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE PANEL, UNREADABLE DIRECTION.
// ═══════════════════════════════════════════════════════════════════════════

describe("the progress panel when cert_schedules could not be READ", () => {
  const text = () => collapsed(panel({ ceu: LOOKS_UNSCHEDULED, readable: false }));

  it("does not tell staff ABCAC never set the requirement", () => {
    expect(text()).not.toContain(BLAMES_ABCAC);
  });

  it("says the requirement could not be loaded instead", () => {
    expect(text()).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });

  it("prints no 'not set' anywhere — not in the tile, not in a denominator", () => {
    // The whole point: "not set" is a claim about ABCAC's configuration, and a
    // failed read is no evidence for it. Checked over the WHOLE panel, not just
    // the four denominators, so a single surviving one is caught.
    expect(text()).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("still prints the member's own approved hours, which came from a different read", () => {
    // ceu_records succeeded; only cert_schedules failed, so every NUMERATOR is
    // true and is kept. Only the denominator it could not read is withheld.
    const t = text();
    expect(t).toContain(`23 / ${DASH} hrs`);
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${DASH}`);
    }
  });

  it("dashes every denominator rather than naming a figure it could not read", () => {
    const t = text();
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${DASH}`);
      expect(t).not.toContain(`${figure.earned} / ${figure.required}`);
    }
  });

  it("does not claim the member is compliant", () => {
    expect(text()).not.toMatch(/\bCompliant\b/);
  });

  it("reuses the label every other unreadable surface already prints", () => {
    // Reuse, not a fifth spelling: the CEU card on this same page, /account/ceus
    // and /account/renewals all print this constant.
    expect(REQUIREMENT_UNAVAILABLE_LABEL).toBe("Could not be loaded");
    expect(panelSource()).toContain("REQUIREMENT_UNAVAILABLE_LABEL");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE TRUE DIRECTION. Refusing a true statement is also a bug.
//    These are the over-firing guards.
// ═══════════════════════════════════════════════════════════════════════════

describe("the genuine 'not set' path is untouched", () => {
  const text = () => collapsed(panel({ ceu: LOOKS_UNSCHEDULED, readable: true }));

  it("still reads 'Requirement not set by ABCAC'", () => {
    expect(text()).toContain(BLAMES_ABCAC);
  });

  it("still reads 'not set' in every denominator, not an em dash", () => {
    const t = text();
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
      expect(t).not.toContain(`${figure.earned} / ${DASH}`);
    }
  });

  it("does NOT claim the read failed", () => {
    expect(text()).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});

describe("a published requirement is still scored", () => {
  it("prints neither refusal, and divides by the real figures", () => {
    const t = collapsed(panel({ ceu: compliance(), readable: true }));
    expect(t).not.toContain(BLAMES_ABCAC);
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(REQUIREMENT_UNSET_LABEL);
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${figure.required}`);
      expect(t).not.toContain(`${figure.earned} / ${DASH}`);
    }
  });

  it("still names the shortfall", () => {
    expect(collapsed(panel({ ceu: compliance(), readable: true }))).toContain("18 hrs remaining");
  });

  it("still says Compliant when the member is", () => {
    const t = collapsed(
      panel({
        ceu: compliance({ totalApproved: 41, remaining: 0, compliant: true, status: "compliant", percent: 100 }),
        readable: true,
      }),
    );
    expect(t).toContain("Compliant");
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(BLAMES_ABCAC);
  });

  it("still marks an unconfirmed requirement provisional", () => {
    const t = collapsed(
      panel({
        ceu: compliance({
          totalApproved: 41,
          remaining: 0,
          compliant: true,
          status: "compliant",
          requirementsConfirmed: false,
        }),
        readable: true,
      }),
    );
    expect(t).toContain("Compliant (provisional)");
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE DEFAULT, AND THE PRECEDENCE.
// ═══════════════════════════════════════════════════════════════════════════

describe("an omitted requirementReadable keeps the old meaning", () => {
  it("defaults to readable, so an un-migrated caller is unchanged", () => {
    const withoutProp = collapsed(panel({ ceu: LOOKS_UNSCHEDULED, omitProp: true }));
    const explicit = collapsed(panel({ ceu: LOOKS_UNSCHEDULED, readable: true }));
    expect(withoutProp).toBe(explicit);
    expect(withoutProp).toContain(BLAMES_ABCAC);
    expect(withoutProp).toContain(`23 / ${REQUIREMENT_UNSET_LABEL} hrs`);
  });

  it("the default is declared in the signature, not reconstructed from the status", () => {
    expect(panelSource()).toContain("requirementReadable = true");
  });
});

describe("readability is checked BEFORE the status it causes", () => {
  it("an unreadable read wins even when the compliance object still looks scored", () => {
    // A caller that says "unreadable" while the compliance object looks fine
    // must get the refusal, not the score: the object was built from the read
    // that failed. Same precedence requirementClaim() gives "unavailable" over
    // "unpublished", and the CEU card gives schedulesUnavailable over "unknown".
    const t = collapsed(panel({ ceu: compliance(), readable: false }));
    expect(t).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(BLAMES_ABCAC);
    expect(t).not.toContain("18 hrs remaining");
    expect(t).toContain(`23 / ${DASH} hrs`);
  });

  it("the panel no longer derives the unset branch from the status alone", () => {
    // The original line. If it comes back, the prop is decorative.
    const source = panelSource();
    expect(source).not.toMatch(
      /sub=\{\s*compliance\.status === "unknown"\s*\?\s*"Requirement not set by ABCAC"/,
    );
    expect(source).toMatch(/const requirementUnknown =\s*requirementReadable &&/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE DENOMINATORS, over an independent fixture table.
// ═══════════════════════════════════════════════════════════════════════════

describe("the denominators — the fixture table, cross-checked against the source", () => {
  it("has one row per CEU figure the panel prints, and the count is pinned", () => {
    // If the panel grows or loses a figure, this number is wrong and every loop
    // above is measuring the wrong thing. Fail here rather than silently
    // iterating a shorter list.
    expect(CEU_FIGURES).toHaveLength(4);
    expect(new Set(CEU_FIGURES.map((f) => f.field)).size).toBe(4);
    expect(new Set(CEU_FIGURES.map((f) => f.earned)).size).toBe(4);
    expect(new Set(CEU_FIGURES.map((f) => f.required)).size).toBe(4);
  });

  it("source → fixture: every denominator in the panel is a fixture row", () => {
    const fields = Array.from(
      panelSource().matchAll(/requirementDenominator\(compliance\.(\w+)\)/g),
      (m) => m[1],
    );
    expect(fields.length).toBe(CEU_FIGURES.length);
    expect(new Set(fields)).toEqual(new Set(CEU_FIGURES.map((f) => f.field)));
  });

  it("fixture → source: every fixture row is actually wired in the panel", () => {
    const source = panelSource();
    for (const figure of CEU_FIGURES) {
      expect(source).toContain(`requirementDenominator(compliance.${figure.field})`);
    }
  });

  it("no CEU figure still prints requirementLabel(compliance.…) directly", () => {
    // requirementLabel(null) is "not set". Every denominator in the panel must
    // route through the helper that checks the read first; the helper itself
    // still calls requirementLabel(value), which is why this is scoped to the
    // `compliance.` form.
    expect(panelSource()).not.toContain("requirementLabel(compliance.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE TWO SURFACES MUST AGREE — asserted over the WHOLE PAGE.
// ═══════════════════════════════════════════════════════════════════════════

describe("5a. the deep walker really does reach inside the panel", () => {
  // Without this the whole-page group below is decoration: `printedStrings`
  // stops at a component element and reads its props, which is exactly how the
  // panel printed "Requirement not set by ABCAC" under a green suite.
  it("the shallow walker cannot see panel-only text on the page", async () => {
    expect(collapsed(await renderAdmin(unreadable))).not.toContain(PANEL_ONLY);
  });

  it("the deep walker can", async () => {
    expect(deepCollapsed(await renderAdmin(unreadable))).toContain(PANEL_ONLY);
  });

  it("and it reaches the panel's CEU figures, not just its heading", async () => {
    const t = deepCollapsed(await renderAdmin(published));
    expect(t).toContain("23 / 41 hrs");
  });
});

describe.each([
  ["the read FAILED", unreadable],
])("5b. the page does not contradict itself when %s", (_label, resolve) => {
  const text = async () => deepCollapsed(await renderAdmin(resolve));

  it("prints 'Requirement not set by ABCAC' nowhere on the page", async () => {
    expect(await text()).not.toContain(BLAMES_ABCAC);
  });

  it("prints no 'Requirement not set' badge or claim anywhere on the page", async () => {
    // The shorter form, so neither the card's badge nor the panel's sub-label
    // can survive under a different wording.
    expect(await text()).not.toContain("Requirement not set");
  });

  it("prints 'not set' as a denominator nowhere on the page", async () => {
    expect(await text()).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("says 'Could not be loaded' instead, on both surfaces", async () => {
    const t = await text();
    expect(t).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    // Once in the card's badge, once in the panel's tile sub-label.
    const hits = t.split(REQUIREMENT_UNAVAILABLE_LABEL).length - 1;
    expect(hits).toBeGreaterThanOrEqual(2);
  });

  it("leaks no Postgres text to the staff screen", async () => {
    const t = await text();
    expect(t).not.toContain(PG_MESSAGE);
    expect(t).not.toMatch(DB_WORDS);
  });
});

describe.each([
  ["a NULL-valued schedule row", unsetRow],
  ["an EMPTY but readable cert_schedules", emptyTable],
])("5c. the whole page keeps the genuine claim — %s", (_label, resolve) => {
  const text = async () => deepCollapsed(await renderAdmin(resolve));

  it("still reads 'Requirement not set by ABCAC' in the panel", async () => {
    expect(await text()).toContain(BLAMES_ABCAC);
  });

  it("still reads 'not set' in the panel's denominators", async () => {
    const t = await text();
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
    }
  });

  it("claims nowhere on the page that the read failed", async () => {
    expect(await text()).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});

describe("5d. a published requirement is scored on the whole page", () => {
  const text = async () => deepCollapsed(await renderAdmin(published));

  it("prints neither refusal", async () => {
    const t = await text();
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(BLAMES_ABCAC);
    expect(t).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("divides by the published figures", async () => {
    const t = await text();
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${figure.required}`);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. THE MECHANISM, not just the outcome.
// ═══════════════════════════════════════════════════════════════════════════

describe("the panel consumes the read-failure signal the page already had", () => {
  it("the page hands it requirementReadable from schedulesUnavailable", () => {
    expect(pageSource()).toMatch(/requirementReadable=\{!schedulesUnavailable\}/);
  });

  it("the panel declares the prop, so the wiring cannot be silently ignored", () => {
    expect(panelSource()).toContain("requirementReadable");
  });

  it("the signal is still derived from the error, not from emptiness", () => {
    // An empty cert_schedules is byte-for-byte an unreadable one in `safeList`.
    const source = pageSource();
    expect(source).toContain("const schedulesUnavailable = schedulesRead.readFailed;");
    expect(source).toMatch(/safeListWithStatus\(\s*sb\s*\.from\("cert_schedules"\)/);
  });

  it("the panel is still rendered in exactly one place", () => {
    const hits = pageSource().match(/<MemberProgressPanel\b/g) ?? [];
    expect(hits).toHaveLength(1);
  });

  it("no inline spelling of the unavailable label was invented in the panel", () => {
    // Reuse, not a fifth spelling. Scoped over blanked comments, because the
    // panel's own docblock quotes the label in order to explain it.
    const source = panelSource();
    expect(source).not.toContain('"Could not be loaded"');
    expect(source).toContain("REQUIREMENT_UNAVAILABLE_LABEL");
  });
});
