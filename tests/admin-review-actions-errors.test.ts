// ABCAC — the review queues show their own words, never the database's.
//
// Same defect as the one fixed in account-approval-actions.tsx, one file over
// and reachable in ordinary use:
//
//   review-actions.tsx          alert("Update failed: " + result.error)
//   request-review-actions.tsx  alert("Update failed: " + res.error)
//
// review-actions.tsx is the caller of `decideDocument`, which returns
// `describeError(error)` — the raw provider sentence, code and hint included.
// So a `documents` status write refused by documents_status_check put
//
//   code=23514 | new row for relation "documents" violates check constraint
//   "documents_status_check"
//
// in a browser dialog in front of a staff member, mid-review, on two of the
// queues a board member opens first. request-review-actions.tsx did the same
// with the machine tokens the decide actions return ("Update failed: forbidden").
//
// Both controls now do what account-approval-actions.tsx does: the real detail
// goes to the browser console through logAndMask, and an inline notice under
// the buttons carries one plain sentence. Modelled on
// tests/account-approval-actions-errors.test.ts.
//
// This is a source-level guard, not a render test: these are client components
// and the test env is node (no jsdom, by project rule). Everything that matters
// is visible in the source.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { logAndMask, describeError } from "@/lib/member-safe-error";
import { adminActionMessage, ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

const ROOT = path.resolve(__dirname, "..");

const FILES = {
  "review-actions.tsx": path.join(ROOT, "src/components/admin/review-actions.tsx"),
  "request-review-actions.tsx": path.join(
    ROOT,
    "src/components/admin/request-review-actions.tsx",
  ),
};

const sources = Object.fromEntries(
  Object.entries(FILES).map(([name, file]) => [name, readFileSync(file, "utf8")]),
) as Record<keyof typeof FILES, string>;

describe.each(Object.keys(FILES) as (keyof typeof FILES)[])(
  "%s never puts a database error in front of staff",
  (name) => {
    const source = () => sources[name];

    it("calls no alert() at all", () => {
      expect(source()).not.toMatch(/\balert\s*\(/);
    });

    it("reads no .message off anything", () => {
      // Covers error.message, err.message, (error as Error).message, ?.message.
      expect(source()).not.toMatch(/\.\s*message\b/);
      expect(source()).not.toMatch(/\?\.\s*message\b/);
    });

    it("never interpolates a result's error into displayed text", () => {
      // The old shape: "Update failed: " + res.error. Anything that
      // concatenates an error into a string is the bug coming back.
      expect(source()).not.toMatch(/["'`][^"'`]*\+\s*(?:res|result|error)\b/);
      expect(source()).not.toMatch(/(?:res|result)\.error\s*\}/);
    });

    it("routes every failure through logAndMask or adminActionMessage", () => {
      expect(source()).toContain('from "@/lib/member-safe-error"');
      // Each `if (!ok)` / `if (error)` branch that reports must call one of the
      // two maskers, and nothing else may reach setNotice.
      const shown = [...source().matchAll(/setNotice\(([^;]+?)\);/g)].map((m) => m[1].trim());
      expect(shown.length).toBeGreaterThan(0);
      for (const arg of shown) {
        expect(
          arg === "null" || arg.startsWith("logAndMask(") || arg.startsWith("adminActionMessage("),
          `setNotice(${arg})`,
        ).toBe(true);
      }
    });

    it("renders the masked sentence inline, and clears it on retry", () => {
      expect(source()).toContain("{notice && <p");
      expect(source()).toContain("setNotice(null)");
      // Every attempt must clear first, or a successful retry leaves a stale
      // failure sitting under the buttons.
      const attempts = (source().match(/setBusy\(true\);/g) ?? []).length;
      const clears = (source().match(/setNotice\(null\);/g) ?? []).length;
      expect(clears).toBeGreaterThanOrEqual(attempts);
    });

    it("the copy it falls back to is plain English, not a database sentence", () => {
      const copy = [...source().matchAll(/^const UPDATE_FAILED =\s*\n?\s*"([^"]+)"/gm)].map(
        (m) => m[1],
      );
      expect(copy).toHaveLength(1);
      expect(copy[0]).toMatch(/could not be updated/);
      expect(copy[0]).not.toMatch(
        /constraint|relation|supabase|postgres|rls|violates|PGRST|\bSQL\b|\bnull\b/i,
      );
    });
  },
);

describe("review-actions.tsx masks decideDocument's raw provider text", () => {
  it("passes the result's error to logAndMask rather than showing it", () => {
    // decideDocument deliberately RETURNS describeError(error) so the caller
    // can log the real reason — tests/document-decision.test.ts pins that. The
    // UI is therefore the boundary that must mask it.
    expect(sources["review-actions.tsx"]).toContain(
      'setNotice(logAndMask("admin-review-document", result.error, UPDATE_FAILED))',
    );
  });

  it("and what describeError produces really is unsafe to show", () => {
    const raw = describeError({
      code: "23514",
      message:
        'new row for relation "documents" violates check constraint "documents_status_check"',
      details: "Failing row contains (…)",
    });
    expect(raw).toContain("documents_status_check");
    expect(raw).toContain("code=23514");
    // …and logAndMask is what stops it reaching the screen.
    expect(logAndMask("test-review", raw, "This review could not be updated.")).toBe(
      "This review could not be updated.",
    );
  });
});

describe("adminActionMessage turns the decide actions' tokens into English", () => {
  it("translates every machine token the actions can return", () => {
    for (const token of ["unauthorized", "forbidden", "bad_request"]) {
      const shown = adminActionMessage(token);
      expect(shown).not.toBe(token);
      expect(shown).toMatch(/[a-z] [a-z]/); // a sentence, not an identifier
      expect(shown).not.toMatch(/_/);
    }
  });

  it("passes a sentence the action wrote for staff straight through", () => {
    const written = "Enter the SMT candidate or registration reference.";
    expect(adminActionMessage(written)).toBe(written);
  });

  it("falls back to plain copy when there is no error text at all", () => {
    expect(adminActionMessage(undefined)).toBe(ADMIN_ACTION_FAILED);
    expect(adminActionMessage("")).toBe(ADMIN_ACTION_FAILED);
    expect(ADMIN_ACTION_FAILED).not.toMatch(
      /constraint|relation|supabase|postgres|rls|violates|PGRST|\bSQL\b/i,
    );
  });
});

describe("the admin server actions no longer hand provider text to the browser", () => {
  // Masking at the UI is the last line; the first is that the action never
  // returns the provider's words in the first place. Checked at source because
  // these are "use server" modules with real Supabase imports.
  const ACTIONS = [
    "src/app/(admin)/admin/requests/decide-request.ts",
    "src/app/(admin)/admin/requests/decide-verification.ts",
    "src/app/(admin)/admin/testing/actions.ts",
    "src/app/(admin)/admin/automation/actions.ts",
    "src/app/(admin)/admin/automation/config/config-actions.ts",
    "src/app/(admin)/admin/content/actions.ts",
    "src/app/(admin)/admin/members/[id]/cert-actions.ts",
    "src/app/(admin)/admin/members/[id]/cockpit-actions.ts",
    "src/app/(admin)/admin/members/[id]/notify-actions.ts",
    "src/app/(admin)/admin/members/[id]/profile-actions.ts",
    "src/app/(admin)/admin/members/[id]/records-actions.ts",
    "src/app/(admin)/admin/members/[id]/supervision-actions.ts",
    "src/app/(admin)/admin/members/[id]/task-actions.ts",
  ];

  it.each(ACTIONS)("%s returns no error.message", (file) => {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    expect(source).not.toMatch(/error:\s*\w*[Ee]rror\s*[?.]?\.\s*message/);
    expect(source).toContain("ADMIN_ACTION_FAILED");
    expect(source).toContain("logAndMask(");
  });
});
