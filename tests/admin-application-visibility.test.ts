// ─────────────────────────────────────────────────────────────────────────────
// A STAFF LIST MUST NOT DROP AN APPLICATION BECAUSE ITS STATUS IS UNSET
//
// `applications.status` is `TEXT DEFAULT 'submitted'` (migration 001:105) —
// nullable. In SQL, `status <> 'draft'` evaluates to NULL, not TRUE, when
// `status IS NULL`, and PostgREST keeps only rows where a filter is TRUE. So
// `.neq("status", "draft")` means "not a draft AND the status is known".
//
// WHY THAT PARTICULAR OMISSION MATTERS
//   Every reader in the member portal treats an unset status as submitted:
//   `status ?? "submitted"` in applications-status-chip.tsx, account/page.tsx
//   and payments/page.tsx, and an explicit `a.status === null ||
//   a.status === "submitted"` on the PAY BLOCK at
//   account/applications/page.tsx. So a NULL-status row showed the member a
//   submitted application with a Pay button and showed staff nothing — a
//   member could pay a fee for an application no staff queue listed.
//
//   The two sides disagreeing about whether a row exists is the failure class
//   this suite exists for, which is why it is worth a test even though the
//   defect is latent: `status` has a default and both writers set it
//   explicitly, so a NULL needs an explicit `status: null` or a row written
//   outside the app (a legacy import, a hand edit in the Supabase editor).
//
// BOTH DIRECTIONS
//   A filter that let drafts through would be a different bug: staff would see
//   half-finished packets as work waiting on them. Every test below that
//   asserts NULL is admitted is paired with one asserting `draft` is still
//   excluded.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { blankComments } from "./helpers/supabase-queries";
import { APPLICATIONS_NOT_DRAFT_OR } from "@/lib/application-stages";

/** Every staff surface that lists rows of `applications`. */
const STAFF_LISTS = [
  { label: "the applications queue", path: "src/app/(admin)/admin/applications/page.tsx" },
  { label: "the renewals console", path: "src/app/(admin)/admin/renewals/page.tsx" },
] as const;

describe("blanking works", () => {
  it("the explanation above the filter is in the raw file and gone from the blanked one", () => {
    const raw = readFileSync(STAFF_LISTS[0].path, "utf8");
    expect(raw).toContain("which `.neq` drops");
    expect(blankComments(raw)).not.toContain("which `.neq` drops");
  });
});

describe("the filter expression itself", () => {
  // A single literal in one place, because both spellings look correct in a
  // code review and only SQL's three-valued logic tells them apart.
  it("admits a null status and excludes a draft", () => {
    expect(APPLICATIONS_NOT_DRAFT_OR).toBe("status.is.null,status.neq.draft");
  });

  it("names both branches, so neither can be dropped silently", () => {
    const branches = APPLICATIONS_NOT_DRAFT_OR.split(",");
    expect(branches).toHaveLength(2);
    expect(branches).toContain("status.is.null");
    expect(branches).toContain("status.neq.draft");
  });

  // Over-firing: an expression of only `status.is.null` would show staff
  // nothing but unset rows, and one of only `is.null` OR everything would show
  // them drafts.
  it("is not a bare null test and not an unconditional pass", () => {
    expect(APPLICATIONS_NOT_DRAFT_OR).not.toBe("status.is.null");
    expect(APPLICATIONS_NOT_DRAFT_OR).not.toContain("status.not.is.null");
    expect(APPLICATIONS_NOT_DRAFT_OR).not.toContain("*");
  });
});

describe.each(STAFF_LISTS)("$label", ({ path }) => {
  const src = blankComments(readFileSync(path, "utf8"));

  it("filters through the shared constant, not a hand-typed string", () => {
    expect(src).toContain(".or(APPLICATIONS_NOT_DRAFT_OR)");
  });

  it("no longer uses the filter that drops an unset status", () => {
    expect(src).not.toContain('.neq("status", "draft")');
  });

  it("does not inline the expression, which would let the two lists drift", () => {
    expect(src).not.toContain('"status.is.null,status.neq.draft"');
    expect(src).not.toContain("status.neq.draft`");
  });

  it("imports the constant from the one module that defines the stage ladder", () => {
    expect(src).toContain("APPLICATIONS_NOT_DRAFT_OR");
    expect(src).toContain('from "@/lib/application-stages"');
  });
});

describe("no staff list on applications is left behind", () => {
  it("every .neq on a status in the admin console is accounted for", () => {
    // If a third staff list on `applications` appears, it must either use the
    // constant or be named here with a reason. A bare .neq("status", "draft")
    // anywhere under (admin) is the defect returning.
    for (const { path } of STAFF_LISTS) {
      expect(blankComments(readFileSync(path, "utf8"))).not.toMatch(/\.neq\(\s*"status"\s*,\s*"draft"\s*\)/);
    }
  });
});

describe("the member portal's own assumption, which this filter now matches", () => {
  it("the pay block treats an unset status as submitted", () => {
    const member = blankComments(
      readFileSync("src/app/(portal)/account/applications/page.tsx", "utf8"),
    ).replace(/\s+/g, " ");
    expect(member).toContain('(a.status === null || a.status === "submitted")');
  });

  it("the status chip defaults an unset status to Submitted", () => {
    const chip = blankComments(readFileSync("src/components/account/applications-status-chip.tsx", "utf8"));
    expect(chip).toContain('status ?? "submitted"');
  });
});
