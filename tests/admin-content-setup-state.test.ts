// ABCAC — /admin/content survives migrations 070-072 not being applied yet.
//
// The content engine's tables arrive in 070-072, which the owner applies by
// hand. Only the dashboard panel handled that; the four pages the Content tab
// links to each printed the raw failure instead:
//
//   Could not load the calendar: relation "public.content_items" does not exist
//   Could not load facts:        relation "public.abcac_facts" does not exist
//   Could not load topics:       …
//   Could not load items:        …
//
// So a board member clicking Content on a database that is one migration
// behind got a Postgres sentence, on four pages, with nothing telling them
// whether something was broken or simply not installed. Both halves of that are
// now fixed: the not-installed case is a plain setup notice, and ANY other
// failure goes through logAndMask — detail to the server log, one sentence to
// the screen.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

import {
  CONTENT_LOAD_ERROR,
  CONTENT_NOT_SET_UP_BODY,
  CONTENT_NOT_SET_UP_TITLE,
  isMissingTable,
} from "@/lib/content/setup-state";
import { isMissingTable as reExported } from "@/app/(admin)/admin/content/overview-panel";
import { blankComments } from "./helpers/supabase-queries";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** Every screen the Content tab reaches, plus the panel on /admin. */
const SURFACES = [
  "src/app/(admin)/admin/content/page.tsx",
  "src/app/(admin)/admin/content/list/page.tsx",
  "src/app/(admin)/admin/content/facts/page.tsx",
  "src/app/(admin)/admin/content/topics/page.tsx",
  "src/app/(admin)/admin/content/overview-panel.tsx",
];

describe("isMissingTable recognises an unapplied migration and nothing else", () => {
  it("recognises the Postgres 42P01 wording", () => {
    expect(isMissingTable('relation "public.content_items" does not exist')).toBe(true);
    expect(isMissingTable('relation "abcac_facts" does not exist')).toBe(true);
  });

  it("recognises the PostgREST PGRST205 wording", () => {
    expect(
      isMissingTable("Could not find the table 'public.content_topics' in the schema cache"),
    ).toBe(true);
  });

  it("does NOT swallow a real failure that deserves reporting", () => {
    for (const message of [
      "permission denied for table content_items",
      "new row violates row-level security policy",
      'column "topic" does not exist',
      "canceling statement due to statement timeout",
      "JWT expired",
    ]) {
      expect(isMissingTable(message), message).toBe(false);
    }
  });

  it("handles a missing message without throwing", () => {
    expect(isMissingTable(undefined)).toBe(false);
    expect(isMissingTable("")).toBe(false);
  });

  it("is the same function the dashboard panel uses", () => {
    // One definition of "not installed yet", not five guesses at the wording.
    expect(reExported).toBe(isMissingTable);
  });
});

describe("every content screen degrades instead of printing the database", () => {
  it.each(SURFACES)("%s prints no error.message", (file) => {
    const source = read(file);
    expect(source).not.toContain("{error.message}");
    expect(source).not.toMatch(/\{\s*\w+\.error\.message\s*\}/);
    expect(source).not.toMatch(/:\s*\{[^}]*\.\s*message\s*\}/);
  });

  it.each(SURFACES)("%s distinguishes 'not set up' from a real failure", (file) => {
    const source = read(file);
    expect(source).toContain("isMissingTable(");
    expect(source).toContain("CONTENT_NOT_SET_UP_TITLE");
    expect(source).toContain("logAndMask(");
  });

  it.each(SURFACES)("%s reads the shared copy rather than restating it", (file) => {
    const source = read(file);
    expect(source).toContain('from "@/lib/content/setup-state"');
    // No hand-written "migrations 070-072" prose left in the RENDERED output to
    // drift out of date. Comments explaining the mechanism are the point and
    // are excluded, so this reads the code with comments blanked out.
    expect(blankComments(source)).not.toMatch(/migrations\s*\{?"?\s*070/);
  });
});

describe("the copy a board member actually reads", () => {
  it("names the migrations, not a table or an error code", () => {
    expect(CONTENT_NOT_SET_UP_BODY).toContain("070-072");
    for (const copy of [CONTENT_NOT_SET_UP_TITLE, CONTENT_NOT_SET_UP_BODY, CONTENT_LOAD_ERROR]) {
      expect(copy).not.toMatch(
        /content_items|abcac_facts|relation|PGRST|42P01|constraint|\bSQL\b/i,
      );
    }
  });

  it("says nothing has been lost, because nothing has", () => {
    expect(CONTENT_NOT_SET_UP_BODY).toMatch(/nothing (is broken|has been lost)/i);
    expect(CONTENT_LOAD_ERROR).toMatch(/nothing has been lost/i);
  });
});
