// ABCAC — no member-facing control ever puts a database error on the screen.
//
// The reported defects were `alert(error.message)` in
// src/components/account/document-actions.tsx and
// src/components/account/ceu-record-actions.tsx: a raw Supabase/Postgres
// sentence in a browser dialog, in front of a MEMBER. A member who deletes a
// CEU record ABCAC has already reviewed was shown the name of the trigger that
// refused it (migration 053's guard_ceu_delete), which tells them nothing,
// names our tables back at them, and reads as a crash.
//
// Two more of the same shape were in src/components/portal-forms.tsx
// (employment + supervision deletes). All four now do what
// src/components/admin/account-approval-actions.tsx does: run the failure
// through `logAndMask` (real detail to the console, one plain sentence
// returned) and render that sentence INLINE under the control.
//
// This is a source-level guard, not a render test: these are client components
// and the test env is node (no jsdom, by project rule). The things that matter
// are all visible in the source — no dialog, no provider `.message` on a path
// to the UI, the fallback copy is plain English, and the notice is cleared when
// the member retries.
//
// No real member data appears here: the ids below are synthetic.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { logAndMask, describeError } from "@/lib/member-safe-error";
import { MemberMessageError } from "@/lib/member-message-error";
import { blankComments } from "./helpers/supabase-queries";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** Words that only ever appear in text written by a database, not by ABCAC. */
const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b/i;

// Every member-facing control that writes, reads or opens something and can
// therefore hold a provider error. The two reported files are the first two.
const MEMBER_CONTROLS = [
  "src/components/account/document-actions.tsx",
  "src/components/account/ceu-record-actions.tsx",
  "src/components/portal-forms.tsx",
  "src/components/ceu-submit-form.tsx",
  "src/components/document-upload.tsx",
  "src/components/messages-panel.tsx",
  "src/components/profile-form.tsx",
  "src/components/view-file-button.tsx",
  "src/components/certificate-actions.tsx",
];

describe("no member-facing control raises a browser dialog", () => {
  it.each(MEMBER_CONTROLS)("%s calls no window dialog at all", (file) => {
    const source = read(file);
    // `alert(...)` is a modal interruption that loses the member's place; the
    // rest of the portal shows a line of text under the control.
    expect(source).not.toMatch(/\balert\s*\(/);
  });
});

/**
 * portal-forms.tsx throws the SHARED `MemberMessageError` from
 * `@/lib/member-safe-error`'s neighbour `@/lib/member-message-error` for things
 * written for the member ("File must be under 10MB."), and reads `.message` off
 * exactly that. (It used to declare its own class of that name; two classes
 * with one name meant an `instanceof` could be checked against the wrong one,
 * so the file-local copy was collapsed onto the shared module.) That is the
 * repo's deliberate pattern, so those guarded reads are removed before the ban
 * is applied — everything left must be masked.
 */
function withoutGuardedMemberMessages(source: string): string {
  return source.replace(/\w+\s+instanceof\s+MemberMessageError\s*\n?\s*\?\s*\w+\.message/g, "");
}

describe("no member-facing control reads a provider .message", () => {
  it.each(MEMBER_CONTROLS)("%s never reads .message off a provider error", (file) => {
    const source = withoutGuardedMemberMessages(read(file));
    // Covers error.message, err.message, (error as Error).message, ?.message.
    // `logAndMask` is the only thing allowed near a provider error, and it
    // returns the CALLER's sentence, so nothing here needs `.message`.
    expect(source).not.toMatch(/\.\s*message\b/);
    expect(source).not.toMatch(/\?\.\s*message\b/);
  });

  it("the one exception is the SHARED marker class, imported, not re-declared", () => {
    // Comments blanked so the prose above a read cannot be what satisfies this.
    const source = blankComments(read("src/components/portal-forms.tsx"));
    // Every `.message` read in this file is guarded by `instanceof
    // MemberMessageError`, and that name resolves to the shared class — so it
    // can only ever carry a sentence this repo wrote, never a provider's.
    expect(source).toContain('import { MemberMessageError } from "@/lib/member-message-error"');
    // And the file does NOT declare a second class of the same name. Two of
    // them is how an `instanceof` ends up checked against the wrong one, which
    // either masks a sentence written for the member or leaks one that was not.
    expect(source).not.toMatch(/class\s+MemberMessageError\b/);
    // The SAME shape the ban above uses, so a cast — `(err as Error).message`
    // — is located here too. A narrower `\w+\.message` walked straight past it.
    const reads = [...source.matchAll(/\.\s*message\b/g)];
    // Guards the sweep: a rename that matched nothing would pass vacuously.
    expect(reads.length).toBeGreaterThanOrEqual(5);
    for (const match of reads) {
      // The REAL offset of this read. `source.indexOf(match[0])` found the
      // first `err.message` in the file every time, so a sixth, unguarded read
      // added at the bottom was checked against the first one's context and
      // passed.
      const at = match.index ?? -1;
      expect(at, `${match[0]} has no offset`).toBeGreaterThan(-1);
      const before = source.slice(Math.max(0, at - 120), at);
      expect(before, `${match[0]} at ${at}`).toMatch(/instanceof MemberMessageError/);
    }
  });

  it("still marks the sentences portal-forms OWNS, so masking cannot swallow them", () => {
    // The other direction. Refusing to show a true, useful sentence is as much
    // a bug as leaking a raw one: if either of these became a plain
    // `throw new Error(...)`, the catch would mask it and a member who picked a
    // 40MB file would read "We could not save your work just now" instead of
    // being told the file is too big.
    const source = blankComments(read("src/components/portal-forms.tsx"));
    for (const owned of ["File must be under 10MB.", "Use a PDF, JPG, or PNG."]) {
      expect(source, `"${owned}" is no longer marked member-safe`).toContain(
        `throw new MemberMessageError("${owned}")`,
      );
    }
  });

  it("the shared class is the marker those reads rely on", () => {
    // Behavioural, not textual: it must carry its message through and must be
    // distinguishable from the plain Error a Supabase StorageError is.
    const mine = new MemberMessageError("File must be under 10MB.");
    expect(mine).toBeInstanceOf(Error);
    expect(mine.message).toBe("File must be under 10MB.");
    expect(mine instanceof MemberMessageError).toBe(true);
    expect(
      new Error('new row for relation "other_certifications" violates check constraint')
        instanceof MemberMessageError,
    ).toBe(false);
  });
});

describe("every failure branch is masked, and the copy is ABCAC's own", () => {
  it.each(MEMBER_CONTROLS)("%s routes failures through logAndMask", (file) => {
    const source = read(file);
    expect(source).toContain('from "@/lib/member-safe-error"');
    expect(source).toContain("logAndMask(");
  });

  it.each(MEMBER_CONTROLS)("%s hands every caught error to logAndMask", (file) => {
    const source = read(file);
    // Every `catch (x)` must pass x to logAndMask rather than inspect it. A
    // bare `catch {}` has nothing to leak and is fine.
    const caught = [...source.matchAll(/catch\s*\(\s*(\w+)\s*\)/g)].map((m) => m[1]);
    for (const name of caught) {
      expect(source, `${file}: catch (${name}) must be masked`).toMatch(
        new RegExp(`logAndMask\\([^)]*\\b${name}\\b`),
      );
    }
  });

  it("the fallback copy the four reported controls show is plain English", () => {
    const copy = [
      ...read("src/components/account/document-actions.tsx").matchAll(
        /^const (?:SAVE|DELETE)_FAILED =\s*\n?\s*"([^"]+)"/gm,
      ),
      ...read("src/components/account/ceu-record-actions.tsx").matchAll(
        /^const (?:SAVE|DELETE)_FAILED =\s*\n?\s*"([^"]+)"/gm,
      ),
      ...read("src/components/portal-forms.tsx").matchAll(
        /^const (?:EMPLOYMENT|SUPERVISION)_DELETE_FAILED =\s*\n?\s*"([^"]+)"/gm,
      ),
    ].map((m) => m[1]);
    // Two per file: a save/delete pair in each of the first two, and the two
    // delete sentences in portal-forms.
    expect(copy).toHaveLength(6);
    for (const line of copy) {
      // Says what happened AND what to do next.
      expect(line).toMatch(/couldn't/i);
      expect(line).toMatch(/try again|refresh/i);
      expect(line).not.toMatch(DB_WORDS);
    }
  });
});

describe("a stale failure never survives a successful retry", () => {
  // Each delete control clears its notice at the top of the handler, so a
  // second attempt that works does not leave red text under the button.
  const DELETE_CONTROLS = [
    "src/components/account/document-actions.tsx",
    "src/components/account/ceu-record-actions.tsx",
    "src/components/portal-forms.tsx",
    "src/components/view-file-button.tsx",
    "src/components/certificate-actions.tsx",
  ];

  it.each(DELETE_CONTROLS)("%s clears the notice before retrying", (file) => {
    expect(read(file)).toContain("setNotice(null)");
  });

  it.each([
    "src/components/account/document-actions.tsx",
    "src/components/account/ceu-record-actions.tsx",
  ])("%s renders the masked sentence inline, not in a dialog", (file) => {
    const source = read(file);
    expect(source).toContain("setNotice(logAndMask(");
    expect(source).toContain("{notice && <Notice>");
  });
});

describe("logAndMask is what makes that safe", () => {
  // The exact shape migration 053's guard produces when a member edits a CEU
  // record ABCAC has already reviewed. Synthetic — no real member row.
  const guardError = {
    code: "P0001",
    message: 'a reviewed CEU record cannot be modified (relation "ceu_records", guard_ceu_write)',
    details: "Failing row contains (00000000-0000-0000-0000-000000000000, …)",
    hint: null,
  };

  it("returns the caller's sentence, never the provider's", () => {
    const shown = logAndMask("test-ceu-delete", guardError, "We couldn't delete that CEU record.");
    expect(shown).toBe("We couldn't delete that CEU record.");
    expect(shown).not.toMatch(DB_WORDS);
    expect(shown).not.toContain("ceu_records");
  });

  it("keeps the real detail available to staff in the log line", () => {
    expect(describeError(guardError)).toContain("guard_ceu_write");
    expect(describeError(guardError)).toContain("code=P0001");
  });

  it("masks a Supabase StorageError too — it IS an Error, so err.message leaked it", () => {
    class StorageError extends Error {}
    const shown = logAndMask(
      "test-upload",
      new StorageError("new row violates row-level security policy for bucket ceu-certificates"),
      "We couldn't upload that file.",
    );
    expect(shown).toBe("We couldn't upload that file.");
    expect(shown).not.toMatch(DB_WORDS);
  });
});
