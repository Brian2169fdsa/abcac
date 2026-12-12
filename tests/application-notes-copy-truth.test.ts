import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { blankComments } from "./helpers/supabase-queries";

/**
 * Three things the certification application flow told people that were not
 * true, and one of them published staff's internal remarks to the member.
 *
 * All three are COPY, so these are source-text assertions — and source-text
 * assertions have one well-known way of being useless here: they pass against
 * the author's own comments. A comment saying "we used to promise email" would
 * satisfy a naive `toContain`, and the explanation of a removed sentence would
 * keep the sentence findable forever. So every assertion runs against the
 * source with comments BLANKED (positions preserved, `blankComments`), and the
 * first test below proves the blanking works rather than assuming it.
 *
 * The second trap: JSX splits a sentence across lines and indentation, so a
 * sentence present on screen is absent from the raw file. Every file is read
 * through `collapsed()`, which folds all whitespace to single spaces, before
 * any sentence is looked for.
 */

const ROOT = path.join(__dirname, "..");

const ADMIN_LIST = "src/app/(admin)/admin/applications/page.tsx";
const WORKSPACE = "src/components/digital-application-workspace.tsx";
const REVIEW_PANEL = "src/components/admin/member-application-review.tsx";
const MEMBER_STATUS = "src/app/(portal)/account/applications/page.tsx";

/** The file's code with comments blanked. */
function code(relative: string): string {
  return blankComments(readFileSync(path.join(ROOT, relative), "utf8"));
}

/** The same, with every run of whitespace folded — how the sentence reads. */
function collapsed(relative: string): string {
  return code(relative).replace(/\s+/g, " ");
}

/** The raw file, comments and all. Only used to prove the blanking matters. */
function raw(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8").replace(/\s+/g, " ");
}

describe("the comment blanking these assertions depend on", () => {
  it("removes a sentence that appears only in a comment", () => {
    const sample = `const a = 1; // Members are emailed on changes.\n/* Internal review notes */\nconst b = "kept";`;
    const blanked = blankComments(sample);
    expect(blanked).not.toContain("Members are emailed");
    expect(blanked).not.toContain("Internal review notes");
    // String literals — the thing people actually read — must survive.
    expect(blanked).toContain('"kept"');
    // Byte positions are preserved, so a line number stays a line number.
    expect(blanked).toHaveLength(sample.length);
  });

  it("is actually doing work on the review panel, not passing trivially", () => {
    // This file explains in its own docblock what the old label said. If the
    // blanking ever stopped working, the absence tests below would pass against
    // that explanation instead of against the code — so prove the explanation
    // IS in the file and IS removed.
    expect(raw(REVIEW_PANEL)).toContain("Internal review notes");
    expect(collapsed(REVIEW_PANEL)).not.toContain("Internal review notes");
  });
});

describe("nothing promises an email that is never sent", () => {
  // `ensureNotification` writes a row in `notifications` and nothing else, and
  // migration 005's trigger calls `notify_events()`, which no-ops while the
  // Vault secrets are unset. No application status change sends mail.

  it("the admin console does not tell staff the member was emailed", () => {
    const text = collapsed(ADMIN_LIST);
    expect(text).not.toContain("Members are emailed");
    expect(text).not.toMatch(/emailed on changes/i);
  });

  it("the admin console says plainly that no email goes out", () => {
    // Not merely silent: a staff member who is not told will assume the old
    // behaviour, which is exactly the failure — they do not follow up.
    expect(collapsed(ADMIN_LIST)).toContain("no email is sent");
  });

  it("the member is not told to expect an email about a decision", () => {
    const text = collapsed(WORKSPACE);
    expect(text).not.toContain("notified here and by email");
    expect(text).not.toMatch(/by email when there is a decision/i);
  });

  it("the member is told where the decision will actually appear", () => {
    const text = collapsed(WORKSPACE);
    expect(text).toContain("appears on this page and in your notifications");
    expect(text).toContain("rather than waiting for an email");
  });
});

describe("the note staff type is labelled as what it is: member-facing", () => {
  // `applications.admin_notes` is written in exactly one place — this panel,
  // through setApplicationReview — and read by the member under the heading
  // "Note from ABCAC" on /account/applications and in the packet workspace.

  it("does not call it internal", () => {
    const text = collapsed(REVIEW_PANEL);
    expect(text).not.toContain("Internal review notes");
    // "Admin notes" as a LABEL is the misleading part. The column name may
    // still appear in the write payload, so the label is what is asserted.
    expect(text).not.toMatch(/>\s*Admin notes\s*</);
  });

  it("says the member reads it", () => {
    const text = collapsed(REVIEW_PANEL);
    expect(text).toContain("Note to the member");
    expect(text).toMatch(/they read this/i);
  });

  it("previews it under the heading the member actually sees", () => {
    const text = collapsed(REVIEW_PANEL);
    expect(text).toContain("The member sees, under");
    expect(text).toContain("Note from ABCAC");
    // The preview must show the TYPED text, not a static example — otherwise it
    // is decoration. `notes` is the state the textarea is bound to.
    expect(text).toMatch(/\{notes\.trim\(\) \|\|/);
  });

  it("says something honest while the field is empty", () => {
    // An empty preview area reads as "nothing will be sent" only by accident;
    // say it.
    expect(collapsed(REVIEW_PANEL)).toMatch(/nothing, while this is empty/);
  });

  it("still writes the same column, so the preview is not a lie", () => {
    // If the write moved to another column the preview would be describing a
    // field nobody reads. The heading the preview quotes has to be the one the
    // member's own page prints, against the same column.
    expect(collapsed(REVIEW_PANEL)).toContain("admin_notes: notes");
    const member = collapsed(MEMBER_STATUS);
    expect(member).toContain("Note from ABCAC");
    expect(member).toContain("admin_notes");
  });
});
