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
 * portal-forms.tsx throws its OWN `MemberMessageError` for things written for
 * the member ("File must be under 10MB."), and reads `.message` off exactly
 * that. That is the repo's deliberate pattern, so those guarded reads are
 * removed before the ban is applied — everything left must be masked.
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

  it("the one exception is a class declared in the file for ABCAC's own copy", () => {
    const source = read("src/components/portal-forms.tsx");
    // Every `.message` read in this file is guarded by `instanceof
    // MemberMessageError`, and that class is declared here — so it can only
    // ever carry a sentence this repo wrote, never a provider's.
    expect(source).toMatch(/class MemberMessageError extends Error/);
    const reads = [...source.matchAll(/(\w+)\.message/g)].map((m) => m[0]);
    for (const r of reads) {
      const index = source.indexOf(r);
      const before = source.slice(Math.max(0, index - 120), index);
      expect(before, r).toMatch(/instanceof MemberMessageError/);
    }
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
