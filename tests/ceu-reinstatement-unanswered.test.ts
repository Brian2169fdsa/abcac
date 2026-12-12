// ABCAC — the REINSTATEMENT CE requirement is unanswered, and the portal says
// so rather than quoting the renewal figure as if it were settled.
//
// ── Why this matters more than it looks ─────────────────────────────────────
// `cert_schedules` expresses exactly ONE continuing-education requirement per
// credential: the renewal requirement (migration 016, widened by 066). Whether
// reinstating a lapsed credential needs the same hours, more, fewer, or hours
// inside some window, is nowhere in this repo — not in a migration, not in a
// seed, not in the docs — and no ABCAC source confirms or contradicts any
// answer. It is a question for the administrator.
//
// And it is not an edge case. Roughly 144 of the 260 live certifications are
// recorded EXPIRED — the legacy roster now being invited into the portal — so
// the expired branch of /account/ceus is MOST of the people who read it, on the
// page they opened in order to reinstate. That page printed:
//
//   "this is the 40-hour requirement for reinstating the CAC you held"
//
// which states a number nobody has confirmed applies, as fact, to about 144
// real people. The figure is still shown — it is the only published
// requirement for that credential, and a blank screen helps nobody — but it is
// labelled as the RENEWAL schedule, with one sentence saying reinstatement has
// not been published and to contact ABCAC.
//
// This file exists to stop the guess coming back, in either direction: nobody
// may restore the claim, and nobody may invent a reinstatement column to make
// the sentence go away.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE,
  REQUIREMENT_UNSET_NOTE,
  governingCredential,
  requirementsFromSchedule,
  computeCompliance,
  standingNote,
} from "@/lib/ceu-compliance";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("the sentence an expired member reads", () => {
  it("names the renewal schedule and sends them to ABCAC for reinstatement", () => {
    const note = REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE;
    expect(note).toMatch(/renewal requirement/i);
    expect(note).toMatch(/not published a separate reinstatement requirement/i);
    expect(note).toMatch(/contact ABCAC/i);
  });

  it("quotes no hours figure of its own", () => {
    // The number on the page comes from the member's cert_schedules row. This
    // sentence must never carry one, or it becomes the guess it exists to stop.
    expect(REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE).not.toMatch(/\d/);
  });

  it("standingNote('expired') no longer says the figure is what reinstating needs", () => {
    const note = standingNote("expired");
    expect(note).toMatch(/expired/i);
    expect(note).toMatch(/renewal schedule/i);
    // The old wording, which asserted the renewal figure answers reinstatement.
    expect(note).not.toMatch(/what reinstating it needs/i);
    expect(note).not.toMatch(/not published this requirement/i);
    expect(note).not.toBe(REQUIREMENT_UNSET_NOTE);
  });
});

describe("/account/ceus prints it for exactly the members it is about", () => {
  const source = read("src/app/(portal)/account/ceus/page.tsx");

  it("imports the note from ceu-compliance rather than writing its own copy", () => {
    expect(source).toContain("REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE");
    expect(source).toMatch(/REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE,?\s*\n\} from "@\/lib\/ceu-compliance"/);
  });

  it("prints it only for an expired holder who was shown a figure", () => {
    // With an unknown requirement there is no number to mistake for a
    // reinstatement rule, and standingNote() has already said so.
    expect(source).toMatch(
      /\{standing === "expired" && !unknown && \(\s*\n?\s*<p[^>]*>\{REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE\}<\/p>/,
    );
  });

  it("the hero no longer calls the figure the requirement for reinstating", () => {
    // The whole page, comments included, must not contain the old claim.
    expect(source).not.toMatch(/requirement for reinstating/i);
    expect(source).toMatch(/renewal requirement published for the/);
  });
});

describe("nothing in the repo has invented an answer", () => {
  it("no migration adds a reinstatement CE requirement column", () => {
    const dir = path.join(ROOT, "supabase/migrations");
    const hits: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
      const sql = readFileSync(path.join(dir, file), "utf8");
      // Statements only — a comment may legitimately discuss the open question.
      const statements = sql
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("--"))
        .join("\n");
      if (/reinstat\w*_(?:ceu|total|hours)|ceu_reinstat/i.test(statements)) hits.push(file);
    }
    expect(
      hits,
      "a reinstatement CE requirement is an open ABCAC question; encoding one quotes a "
        + "figure nobody has confirmed to about 144 real members:\n"
        + hits.join("\n"),
    ).toEqual([]);
  });

  it("requirementsFromSchedule still reads one requirement per credential", () => {
    // If a reinstatement requirement is ever added it will need a second shape
    // here. Until then there is one, and an expired member is measured against
    // it with the note above attached.
    const req = requirementsFromSchedule({
      ceu_total_required: 40,
      ceu_ethics_required: 3,
      ceu_cultural_required: 3,
      ceu_clinical_supervision_required: 0,
      ceu_in_service_max: null,
      ceu_requirements_confirmed: true,
    });
    expect(Object.keys(req).sort()).toEqual(
      ["clinicalSupervision", "confirmed", "cultural", "ethics", "inServiceMax", "total"].sort(),
    );
  });

  it("an expired holder is still measured and still shown their hours", () => {
    // The point is not to withhold the figure — it is the only published one.
    const { credential, standing } = governingCredential([
      { cert_type: "CADAC", status: "expired", expiration_date: "2024-06-30" },
    ]);
    expect(standing).toBe("expired");
    expect(credential?.cert_type).toBe("CADAC");
    const result = computeCompliance(
      [{ hours: 12, category: "General", status: "approved" }],
      requirementsFromSchedule({ ceu_total_required: 40, ceu_ethics_required: 3, ceu_cultural_required: 3 }),
    );
    expect(result.totalApproved).toBe(12);
    expect(result.requiredTotal).toBe(40);
    expect(result.remaining).toBe(28);
  });
});

describe("the renewal-cycle window is the other open question", () => {
  it("every approved record counts, whatever its completion date", () => {
    // Deliberate: the cycle's START is not recorded anywhere (certifications
    // carries only expiration_date), so windowing would DISCARD hours a member
    // really earned and had approved. Telling someone they are short of hours
    // they hold is worse than counting an old one. Recorded here so a future
    // change to this behaviour is a decision, not a drift.
    const result = computeCompliance(
      [
        { hours: 20, category: "General", status: "approved" },
        { hours: 20, category: "General", status: "approved" },
      ],
      requirementsFromSchedule({
        ceu_total_required: 40,
        ceu_ethics_required: 0,
        ceu_cultural_required: 0,
      }),
    );
    expect(result.totalApproved).toBe(40);
    expect(result.remaining).toBe(0);
  });

  it("ceu-compliance.ts records why, so the next reader does not call it a bug", () => {
    const source = read("src/lib/ceu-compliance.ts");
    expect(source).toMatch(/cycle/i);
    expect(source).toMatch(/open question for the administrator/i);
    expect(source).toMatch(/WHAT ENCODING AN ANSWER WOULD NEED/);
    expect(source).toMatch(/cert_schedules/);
  });
});
