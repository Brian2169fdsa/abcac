// ABCAC — "Your Certification Insights" must not blame ABCAC for a failed read
// on the same screen where the rail says the read failed.
//
// ── Why this file exists ────────────────────────────────────────────────────
// src/components/agent/member-agent-panel.tsx printed, to the member:
//
//   "You have N approved this cycle. ABCAC has not published the renewal
//    requirement for your credential yet, so your progress cannot be scored —
//    keep logging your hours."
//
// driven by `ceu.status === "unknown" || ceu.requiredTotal === null`, with no
// read-failure input. Those are the shape of an unreadable `cert_schedules`
// just as much as of an unscheduled credential, and the dashboard hands the
// panel `ceu={ceuCompliance}` directly. So on a failed read the SAME page
// said, within one screen:
//
//   • banner + rail (PR #230 and the plan step): "could not be loaded"
//   • this panel, a few hundred pixels down:    "ABCAC has not published…"
//
// Two answers to one question is worse than one wrong answer, because the
// member cannot tell which to believe.
//
// ── The assertion that makes this file worth anything ───────────────────────
// JSX splits that sentence across text nodes ("ABCAC has not" / " published
// the renewal requirement…"). A harness that joins printed strings with a
// separator — as tests/member-plan-requirement-truth.test.ts does, with
// "\u0000" — therefore CANNOT see it with `toContain`, and a `not.toContain`
// against it passes for a page that prints the sentence in full. That is why
// the panel survived the plan-step work with its own tests green.
//
// So everything here runs through `collapsed()`, and the first group proves
// `collapsed()` actually catches a deliberately split sentence while the
// separator-joined form does not. Without that proof the rest is decoration.
//
// Node environment, no jsdom, no react-testing-library: the panel is a plain
// function and the returned element tree is walked for strings.
//
// Every id and figure below is synthetic. No real member data appears.

import { describe, it, expect } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";

(globalThis as unknown as { React: typeof React }).React = React;

import { MemberAgentPanel } from "@/components/agent/member-agent-panel";
import {
  REQUIREMENT_UNAVAILABLE_PLAN_NOTE,
  type ComplianceResult,
} from "@/lib/ceu-compliance";

/** The sentence that must never print over a failed read. */
const BLAMES_ABCAC = "ABCAC has not published the renewal requirement for your credential yet";
/** The replacement's distinctive clause. */
const SAYS_UNREADABLE = "could not be loaded just now";

// ── Text extraction ─────────────────────────────────────────────────────────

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

// ── Fixtures ────────────────────────────────────────────────────────────────

function compliance(overrides: Partial<ComplianceResult> = {}): ComplianceResult {
  return {
    totalApproved: 12,
    ethics: 1,
    cultural: 1,
    clinicalSupervision: 0,
    inService: 0,
    requiredTotal: 40,
    requiredEthics: 3,
    requiredCultural: 3,
    remaining: 28,
    compliant: false,
    status: "behind",
    unknownRequirements: [],
    ...overrides,
  } as ComplianceResult;
}

/** The shape an unreadable cert_schedules produces downstream. */
const LOOKS_UNSCHEDULED = compliance({
  requiredTotal: null,
  requiredEthics: null,
  requiredCultural: null,
  remaining: null,
  compliant: false,
  status: "unknown",
});

const PANEL_FILE = "src/components/agent/member-agent-panel.tsx";
const DASHBOARD_FILE = "src/app/(portal)/account/page.tsx";

// ── 0. The harness itself ───────────────────────────────────────────────────

describe("the normalizer can see a sentence JSX split across text nodes", () => {
  // Built the way JSX builds it: the panel's own source wraps this sentence
  // over three lines, so React receives it as several children.
  const split = React.createElement(
    "p",
    null,
    "You have 12 hours approved this cycle. ABCAC has not",
    " published the renewal requirement for your credential yet",
    ", so your progress cannot be scored.",
  );

  it("collapsed() finds it", () => {
    expect(collapsed(split)).toContain(BLAMES_ABCAC);
  });

  it("the separator-joined form DOES NOT — which is how the panel slipped through", () => {
    // If this ever starts passing, the separator harness became safe and this
    // file's premise needs revisiting. Until then it documents a real blind
    // spot in the sibling suite rather than asserting a bug.
    expect(separatorJoined(split)).not.toContain(BLAMES_ABCAC);
  });

  it("collapses runs of whitespace rather than deleting them", () => {
    // A normalizer that stripped whitespace entirely would match across word
    // boundaries and report sentences nobody printed.
    expect(collapsed(React.createElement("p", null, "ABCAC   has\n\n  not"))).toBe("ABCAC has not");
    expect(collapsed(React.createElement("p", null, "AB", "CAC"))).toBe("ABCAC");
  });
});

// ── 1. The unreadable direction ─────────────────────────────────────────────

describe("the panel when the requirement could not be READ", () => {
  const rendered = () =>
    MemberAgentPanel({ ceu: LOOKS_UNSCHEDULED, tasks: [], requirementReadable: false });

  it("does not tell the member ABCAC published nothing", () => {
    expect(collapsed(rendered())).not.toContain(BLAMES_ABCAC);
  });

  it("says the requirement could not be loaded instead", () => {
    expect(collapsed(rendered())).toContain(SAYS_UNREADABLE);
  });

  it("uses the same constant the plan step uses, so the two cannot drift", () => {
    expect(collapsed(rendered())).toContain(
      REQUIREMENT_UNAVAILABLE_PLAN_NOTE.replace(/\s+/g, " ").trim(),
    );
  });

  it("still reports the member's own approved hours, which were read fine", () => {
    expect(collapsed(rendered())).toContain("12");
  });

  it("names no requirement total it could not read", () => {
    const text = collapsed(rendered());
    expect(text).not.toContain("40");
    expect(text).not.toMatch(/not set/i);
  });

  it("does not claim the member is compliant", () => {
    expect(collapsed(rendered()).toLowerCase()).not.toContain("requirement met");
  });
});

// ── 2. The TRUE direction — refusing a true statement is also a bug ─────────

describe("the panel keeps the sentences that are TRUE", () => {
  it("a genuinely unscheduled credential still reads 'ABCAC has not published'", () => {
    const text = collapsed(
      MemberAgentPanel({ ceu: LOOKS_UNSCHEDULED, tasks: [], requirementReadable: true }),
    );
    expect(text).toContain(BLAMES_ABCAC);
    expect(text).not.toContain(SAYS_UNREADABLE);
  });

  it("a published requirement is still scored", () => {
    const text = collapsed(
      MemberAgentPanel({ ceu: compliance(), tasks: [], requirementReadable: true }),
    );
    expect(text).not.toContain(BLAMES_ABCAC);
    expect(text).not.toContain(SAYS_UNREADABLE);
    expect(text).toContain("40");
  });

  it("a compliant member is still told so", () => {
    const text = collapsed(
      MemberAgentPanel({
        ceu: compliance({ totalApproved: 40, remaining: 0, compliant: true, status: "compliant" }),
        tasks: [],
        requirementReadable: true,
      }),
    );
    expect(text).not.toContain(BLAMES_ABCAC);
    expect(text).not.toContain(SAYS_UNREADABLE);
  });
});

// ── 3. The default has to be the safe one ───────────────────────────────────

describe("an omitted requirementReadable keeps the old meaning", () => {
  it("defaults to readable, so an un-migrated caller is unchanged", () => {
    const withoutProp = collapsed(MemberAgentPanel({ ceu: LOOKS_UNSCHEDULED, tasks: [] }));
    const explicit = collapsed(
      MemberAgentPanel({ ceu: LOOKS_UNSCHEDULED, tasks: [], requirementReadable: true }),
    );
    expect(withoutProp).toBe(explicit);
    expect(withoutProp).toContain(BLAMES_ABCAC);
  });

  it("readability is checked BEFORE status, because status is derived from the failed read", () => {
    // A caller that says "unreadable" while the compliance object still looks
    // scored must get the refusal, not the score: the object was built from
    // the read that failed.
    const text = collapsed(
      MemberAgentPanel({ ceu: compliance(), tasks: [], requirementReadable: false }),
    );
    expect(text).toContain(SAYS_UNREADABLE);
    expect(text).not.toContain(BLAMES_ABCAC);
  });
});

// ── 4. The dashboard actually wires it ──────────────────────────────────────

describe("the dashboard passes its existing read-failure signal to the panel", () => {
  const dashboard = readFileSync(DASHBOARD_FILE, "utf8");
  const panel = readFileSync(PANEL_FILE, "utf8");

  it("hands the panel requirementReadable from schedulesUnavailable", () => {
    expect(dashboard).toMatch(/requirementReadable=\{!schedulesUnavailable\}/);
  });

  it("the panel declares the prop, so the wiring cannot be silently ignored", () => {
    expect(panel).toContain("requirementReadable");
  });

  it("the panel no longer derives requirementUnknown from status alone", () => {
    // The original line. If it comes back, the prop is decorative.
    expect(panel).not.toMatch(
      /const requirementUnknown =\s*ceu\.status === "unknown" \|\| ceu\.requiredTotal === null;/,
    );
  });
});
