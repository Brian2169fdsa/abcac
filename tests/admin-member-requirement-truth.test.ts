// ABCAC — the STAFF console's CEU card must not report a failed
// `cert_schedules` read as a requirement ABCAC never published.
//
// ── The defect ──────────────────────────────────────────────────────────────
// src/app/(admin)/admin/members/[id]/page.tsx already read `cert_schedules`
// through `safeListWithStatus` and already knew the read had failed
// (`const schedulesUnavailable = schedulesRead.readFailed;`) — PR #234 put that
// signal there for the member PLAN it mirrors. Nothing in the staff-facing
// "Continuing Education (CEUs)" card consumed it, ~330 lines further down, so
// on a failed read the same card said three false things:
//
//   • badge:        "Requirement not set"
//   • four tiles:   "23 / not set", "2 / not set", …  (requirementLabel(null))
//   • sentence:     "ABCAC has not published the … for this credential …
//                    Set the figures in Cert Schedules."  → /admin/schedules
//
// supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing thrown),
// so an unreadable table arrives as an empty one, `requirementsFromSchedule`
// returns UNSET_REQUIREMENTS, `computeCompliance` reports "unknown" and
// `requiredTotal === null` — identical to a credential ABCAC really has not
// scheduled. The harm here is not just a wrong sentence: staff can ACT on it.
// The card invited them to retype figures that are already in the schedule
// table, which overwrites a correct row, and to tell a member their credential
// carries no requirement.
//
// ── What is pinned, in BOTH directions ──────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every group has a twin. A genuinely unset requirement — a NULL-valued
// schedule row, and an EMPTY-but-readable table, which is the case `safeList`
// could never tell from a failure — must still read "Requirement not set",
// still read "not set" in its denominators, and still link /admin/schedules.
// That path is correct and staff rely on it.
//
// ── Two test-design traps this file is built to avoid ───────────────────────
// 1. A JSX-SPLIT SENTENCE. The "ABCAC has not published …" sentence is three
//    JSX children, so a harness that joins printed strings on a separator —
//    `printedStrings(node).join("\u0000")`, as tests/member-plan-requirement-
//    truth.test.ts does — CANNOT see it, and `not.toContain(SENTENCE)` passes
//    for a page that prints it in full. Everything here runs through
//    `collapsed()`, and group 0 proves `collapsed()` catches a deliberately
//    split sentence while the separator-joined form does not.
// 2. A SOURCE-TEXT ASSERTION PASSING AGAINST THIS FILE'S OWN PROSE. The fix's
//    explanatory comments in page.tsx quote the very strings asserted on (they
//    name "/admin/schedules" and "not set" in order to explain why they are not
//    printed). Every source assertion therefore runs over `blankComments()`,
//    which blanks comments while preserving byte offsets.
// 3. VACUITY. The denominator group iterates CEU_FIGURES — a fixture table
//    written out here, not read off the source — cross-checked against the
//    source in BOTH directions and pinned by length, so narrowing the set of
//    tiles in page.tsx cannot merely shorten the loop.
//
// Node environment, no jsdom, no react-testing-library (project rule): the page
// is an async server component, invoked as the plain function it is, and the
// returned element tree is walked for the strings it would print.
//
// Every id, figure and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const MEMBER_ID = "00000000-0000-4000-8000-0000000000a1";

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
  REQUIREMENT_UNAVAILABLE_STAFF_NOTE,
  REQUIREMENT_UNAVAILABLE_PLAN_NOTE,
  REQUIREMENT_UNAVAILABLE_NOTE,
  REQUIREMENT_UNSET_LABEL,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT } from "@/lib/schedules";

import AdminMemberPage from "@/app/(admin)/admin/members/[id]/page";

const ROOT = path.resolve(__dirname, "..");
const PAGE_FILE = "src/app/(admin)/admin/members/[id]/page.tsx";
const pageSource = () => blankComments(readFileSync(path.join(ROOT, PAGE_FILE), "utf8"));

// ── The strings at issue ────────────────────────────────────────────────────

/**
 * The unset sentence's TAIL. Scoped deliberately: the member-plan mirror
 * elsewhere on this same page prints "ABCAC has not published the renewal
 * requirement for your credential yet", so the head alone would make these
 * assertions pass or fail on lib/member-plan.ts rather than on the CEU card.
 */
const BLAMES_ABCAC_TAIL =
  "for this credential, so renewal readiness cannot be scored. Set the figures in";
/** The sentence's head, asserted only together with the tail. */
const BLAMES_ABCAC_HEAD = "ABCAC has not published the";
/** The badge that must not be reused for a read failure. */
const UNSET_BADGE = "Requirement not set";
/** The badge's tooltip, which also asserts ABCAC set nothing. */
const UNSET_TOOLTIP = "Not set by ABCAC";
/** Where the unset branch sends staff — and a read failure must not. */
const SCHEDULES_LINK = "/admin/schedules";
/** The repo's load-fault palette (src/app/(portal)/account/certification-sync). */
const AMBER_FAULT = "border-amber-300 bg-amber-50";

/** A real PostgREST failure shape; its text must never reach a staff screen. */
const PG_MESSAGE = "column cert_schedules.ceu_cultural_required does not exist";
const dbError = () => ({
  code: "42703",
  message: PG_MESSAGE,
  details: `Failing statement: select ${CERT_SCHEDULE_SELECT} from cert_schedules`,
  hint: null,
});
const DB_WORDS = /does not exist|Failing statement|42703|PGRST|relation "/i;

// ── Text extraction ─────────────────────────────────────────────────────────

/** Every string the returned element tree would print, props included. */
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
 * What a reader SEES: adjacent text nodes concatenated, then every run of
 * whitespace collapsed to one space. This is the form in which a JSX-split
 * sentence is still a sentence.
 */
function collapsed(node: unknown): string {
  return printedStrings(node).join("").replace(/\s+/g, " ").trim();
}

/** The separator-joined form, kept ONLY to prove it is blind to the split. */
function separatorJoined(node: unknown): string {
  return printedStrings(node).join("\u0000");
}

/** A constant, normalized the same way, so a comparison is apples to apples. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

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
  id: "00000000-0000-4000-8000-0000000000a2",
  member_id: MEMBER_ID,
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  expiration_date: "2027-06-30",
  sync_enabled: false,
};

/**
 * Four DISTINCT published figures, none equal to any earned figure below, so no
 * denominator can be confused with a numerator or with another tile's number.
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
 * the whole reason the card could not tell them apart.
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
  id: `00000000-0000-4000-8000-0000000000b${i}`,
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
 * THE FIXTURE TABLE. One row per CEU figure the card prints, written out here
 * rather than read off page.tsx, with the hours the fixtures above produce and
 * the requirement PUBLISHED_ROW carries. Cross-checked against the source in
 * both directions, and pinned by length, in "the denominators" group below.
 */
const CEU_FIGURES = [
  { tile: "Approved hours", field: "requiredTotal", earned: 23, required: 41 },
  { tile: "Ethics", field: "requiredEthics", earned: 2, required: 5 },
  { tile: "Cultural Diversity", field: "requiredCultural", earned: 4, required: 7 },
  { tile: "Clinical Supervision", field: "requiredClinicalSupervision", earned: 6, required: 9 },
] as const;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ═══════════════════════════════════════════════════════════════════════════
// 0. THE HARNESS ITSELF. Without this the rest is decoration.
// ═══════════════════════════════════════════════════════════════════════════

describe("the normalizer can see a sentence JSX split across text nodes", () => {
  // Built the way page.tsx builds it: the sentence wraps over three lines and
  // interpolates a list, so React receives it as several children.
  const split = React.createElement(
    "p",
    { className: "mt-3 text-xs text-muted" },
    "ABCAC has not published the ",
    "total hours",
    " for this\n              credential, so renewal readiness cannot be scored. Set the figures in",
    " ",
    React.createElement("a", { href: SCHEDULES_LINK }, "Cert Schedules"),
    ".",
  );
  const SENTENCE = `${BLAMES_ABCAC_HEAD} total hours ${BLAMES_ABCAC_TAIL}`;

  it("collapsed() finds it", () => {
    expect(collapsed(split)).toContain(SENTENCE);
  });

  it("the separator-joined form DOES NOT — which is how such a sentence slips through", () => {
    // If this ever starts passing, the separator harness became safe and this
    // file's premise needs revisiting. Until then it documents a real blind
    // spot in the sibling suite rather than asserting a bug.
    expect(separatorJoined(split)).not.toContain(SENTENCE);
  });

  it("collapses runs of whitespace rather than deleting them", () => {
    // A normalizer that stripped whitespace entirely would match across word
    // boundaries and report sentences nobody printed.
    expect(collapsed(React.createElement("p", null, "ABCAC   has\n\n  not"))).toBe("ABCAC has not");
    expect(collapsed(React.createElement("p", null, "AB", "CAC"))).toBe("ABCAC");
  });

  it("walks props, so an href and a title attribute are visible to these tests", () => {
    expect(collapsed(split)).toContain(SCHEDULES_LINK);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE UNREADABLE DIRECTION.
// ═══════════════════════════════════════════════════════════════════════════

describe("the staff CEU card when cert_schedules could not be READ", () => {
  const text = async () => collapsed(await renderAdmin(unreadable));

  it("does not reuse the 'Requirement not set' badge", async () => {
    const t = await text();
    expect(t).not.toContain(UNSET_BADGE);
    expect(t).not.toContain(UNSET_TOOLTIP);
  });

  it("badges it as unreadable instead, in the repo's amber load-fault palette", async () => {
    const t = await text();
    expect(t).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).toContain(AMBER_FAULT);
  });

  it("does not tell staff ABCAC has published nothing for this credential", async () => {
    const t = await text();
    expect(t).not.toContain(BLAMES_ABCAC_TAIL);
  });

  it("does not send staff to Cert Schedules to retype figures that may be there", async () => {
    const t = await text();
    expect(t).not.toContain(SCHEDULES_LINK);
    expect(t).not.toContain("Cert Schedules");
  });

  it("says what actually happened, in the staff-voiced note", async () => {
    expect(await text()).toContain(norm(REQUIREMENT_UNAVAILABLE_STAFF_NOTE));
  });

  it("still prints the member's own approved hours, which read fine", async () => {
    const t = await text();
    for (const figure of CEU_FIGURES) expect(t).toContain(String(figure.earned));
  });

  it("prints no 'not set' anywhere — not in the badge, not in a denominator", async () => {
    // The whole point: "not set" is a claim about ABCAC's configuration, and a
    // failed read is no evidence for it. Checked here on the WHOLE card, not
    // just the four denominators, so a single surviving one is caught.
    expect(await text()).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("leaks no Postgres text to the staff screen", async () => {
    const t = await text();
    expect(t).not.toContain(PG_MESSAGE);
    expect(t).not.toMatch(DB_WORDS);
  });

  it("does not claim the member is compliant, or not yet compliant", async () => {
    const t = await text();
    expect(t).not.toContain("Not yet compliant");
    expect(t).not.toMatch(/\bCompliant\b/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE TRUE DIRECTION. Refusing a true statement is also a bug.
//    These are the over-firing guards: a genuinely unset requirement must NOT
//    start reading as a read failure.
// ═══════════════════════════════════════════════════════════════════════════

describe.each([
  ["a NULL-valued schedule row", unsetRow],
  ["an EMPTY but readable cert_schedules", emptyTable],
])("the genuine 'not set' path is untouched — %s", (_label, resolve) => {
  const text = async () => collapsed(await renderAdmin(resolve));

  it("still badges it 'Requirement not set', with its tooltip", async () => {
    const t = await text();
    expect(t).toContain(UNSET_BADGE);
    expect(t).toContain(UNSET_TOOLTIP);
  });

  it("still says ABCAC has not published the figures", async () => {
    const t = await text();
    expect(t).toContain(BLAMES_ABCAC_HEAD);
    expect(t).toContain(BLAMES_ABCAC_TAIL);
  });

  it("still links Cert Schedules, which is where staff really do set them", async () => {
    const t = await text();
    expect(t).toContain(SCHEDULES_LINK);
    expect(t).toContain("Cert Schedules");
  });

  it("still reads 'not set' in every denominator, not an em dash", async () => {
    const t = await text();
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
      expect(t).not.toContain(`${figure.earned} / \u2014`);
    }
  });

  it("does NOT claim the read failed", async () => {
    const t = await text();
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(norm(REQUIREMENT_UNAVAILABLE_STAFF_NOTE));
    expect(t).not.toContain(AMBER_FAULT);
  });
});

describe("a published requirement is still scored", () => {
  const text = async () => collapsed(await renderAdmin(published));

  it("prints neither refusal", async () => {
    const t = await text();
    expect(t).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(t).not.toContain(norm(REQUIREMENT_UNAVAILABLE_STAFF_NOTE));
    expect(t).not.toContain(UNSET_BADGE);
    expect(t).not.toContain(BLAMES_ABCAC_TAIL);
  });

  it("prints no 'not set' denominator and no dash denominator", async () => {
    const t = await text();
    for (const figure of CEU_FIGURES) {
      expect(t).not.toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
      expect(t).not.toContain(`${figure.earned} / —`);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE DENOMINATORS, over an independent fixture table.
// ═══════════════════════════════════════════════════════════════════════════

describe("the denominators — the fixture table, cross-checked against the source", () => {
  it("has one row per CEU figure the card prints, and the count is pinned", () => {
    // If page.tsx grows or loses a tile, this number is wrong and every loop
    // below is measuring the wrong thing. Fail here rather than silently
    // iterating a shorter list.
    expect(CEU_FIGURES).toHaveLength(4);
    expect(new Set(CEU_FIGURES.map((f) => f.field)).size).toBe(4);
  });

  it("source → fixture: every denominator in the card is a fixture row", () => {
    const fields = Array.from(
      pageSource().matchAll(/requirementDenominator\(compliance\.(\w+)\)/g),
      (m) => m[1],
    );
    expect(fields.length).toBe(CEU_FIGURES.length);
    expect(new Set(fields)).toEqual(new Set(CEU_FIGURES.map((f) => f.field)));
  });

  it("fixture → source: every fixture row is actually wired in the card", () => {
    const source = pageSource();
    for (const figure of CEU_FIGURES) {
      expect(source).toContain(`requirementDenominator(compliance.${figure.field})`);
    }
  });

  it("no CEU figure still prints requirementLabel(compliance.…) directly", () => {
    // requirementLabel(null) is "not set". Every denominator in the card must
    // route through the helper that checks the read first; the helper itself
    // still calls requirementLabel(value), which is why this is scoped to the
    // `compliance.` form.
    expect(pageSource()).not.toContain("requirementLabel(compliance.");
  });

  it("reads 'not set' only where the requirement really is not set", async () => {
    const t = collapsed(await renderAdmin(unsetRow));
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
      expect(t).not.toContain(`${figure.earned} / —`);
    }
  });

  it("reads an em dash, never 'not set', when the requirement could not be read", async () => {
    const t = collapsed(await renderAdmin(unreadable));
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / —`);
      expect(t).not.toContain(`${figure.earned} / ${REQUIREMENT_UNSET_LABEL}`);
    }
    expect(t).not.toContain(REQUIREMENT_UNSET_LABEL);
  });

  it("names no requirement figure it could not read", async () => {
    const t = collapsed(await renderAdmin(unreadable));
    for (const figure of CEU_FIGURES) {
      expect(t).not.toContain(`${figure.earned} / ${figure.required}`);
    }
  });

  it("scores against the published figures when there are any", async () => {
    const t = collapsed(await renderAdmin(published));
    for (const figure of CEU_FIGURES) {
      expect(t).toContain(`${figure.earned} / ${figure.required}`);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE MECHANISM, not just the outcome.
// ═══════════════════════════════════════════════════════════════════════════

describe("the card consumes the read-failure signal the page already had", () => {
  it("branches on schedulesUnavailable, which comes from the error and not from emptiness", () => {
    const source = pageSource();
    expect(source).toContain("const schedulesUnavailable = schedulesRead.readFailed;");
    expect(source).toMatch(/safeListWithStatus\(\s*sb\s*\.from\("cert_schedules"\)/);
  });

  it("checks the failure BEFORE the 'unknown' status it causes, in badge and sentence alike", () => {
    // An unreadable table is what makes status "unknown", so an unavailable
    // branch placed second would never run. Same precedence requirementClaim()
    // gives "unavailable" over "unpublished" in lib/ceu-compliance.
    const source = pageSource();
    const ternaries = Array.from(source.matchAll(/\{schedulesUnavailable \? \(/g));
    expect(ternaries.length).toBe(2);
    for (const match of ternaries) {
      const after = source.slice(match.index ?? 0);
      const unavailableAt = 0;
      const unknownAt = after.indexOf('compliance.status === "unknown"');
      expect(unknownAt).toBeGreaterThan(unavailableAt);
    }
    // And the two old branch heads are no longer the FIRST test in the chain.
    expect(source).not.toMatch(
      /justify-between gap-4">\s*<span className="font-semibold">Renewal compliance<\/span>\s*\{compliance\.status === "unknown"/,
    );
  });

  it("the staff note is not sent to /admin/schedules and blames nobody", () => {
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toContain(SCHEDULES_LINK);
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toContain("Cert Schedules");
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toContain(BLAMES_ABCAC_HEAD);
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toContain(REQUIREMENT_UNSET_LABEL);
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).toContain("could not be loaded");
  });

  it("is its own sentence, not a fifth copy of a member-facing one", () => {
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toBe(REQUIREMENT_UNAVAILABLE_PLAN_NOTE);
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toBe(REQUIREMENT_UNAVAILABLE_NOTE);
    // Staff-voiced: it speaks ABOUT the member, never TO them.
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).toContain("This member's");
    expect(REQUIREMENT_UNAVAILABLE_STAFF_NOTE).not.toMatch(/\byour\b/i);
  });

  it("the card's unreadable paragraph prints the STAFF-voiced constant, inline text in neither", () => {
    // The mechanism, not just the outcome. The member-facing notes address the
    // reader as the credential holder; swapping one in here would read as a
    // claim about the staff member's own credential.
    const source = pageSource();
    const start = source.lastIndexOf("{schedulesUnavailable ? (");
    const end = source.indexOf(') : compliance.status === "unknown" ? (', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const paragraph = source.slice(start, end);
    expect(paragraph).toContain("REQUIREMENT_UNAVAILABLE_STAFF_NOTE");
    expect(paragraph).not.toContain("REQUIREMENT_UNAVAILABLE_PLAN_NOTE");
    expect(paragraph).not.toContain("REQUIREMENT_UNAVAILABLE_NOTE}");
  });

  it("the badge label is the one every other unreadable surface already uses", () => {
    // Reuse, not a fifth spelling: /account/ceus and /account/renewals print
    // this same constant.
    expect(pageSource()).toContain("REQUIREMENT_UNAVAILABLE_LABEL");
    expect(REQUIREMENT_UNAVAILABLE_LABEL).toBe("Could not be loaded");
  });

  it("the unreadable badge is amber, not the slate the absent-requirement badge uses", () => {
    const source = pageSource();
    const start = source.indexOf("{schedulesUnavailable ? (");
    const end = source.indexOf(') : compliance.status === "unknown" ? (', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const badge = source.slice(start, end);
    expect(badge).toContain(AMBER_FAULT);
    expect(badge).not.toContain("bg-slate-100");
  });
});
