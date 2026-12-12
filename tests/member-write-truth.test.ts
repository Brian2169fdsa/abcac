// ABCAC — a member is never told a write happened when nothing changed, and a
// member who cannot get in is never left with nowhere to click.
//
// ── The class of defect ─────────────────────────────────────────────────────
// A PostgREST UPDATE or DELETE that matches ZERO rows is NOT an error. It
// resolves `{ data: …, error: null }`, so
//
//     const { error } = await sb.from("profiles").update(patch).eq("id", id);
//     if (!error) flash("Saved.");
//
// prints a confirmation for a write that changed not one column. The causes are
// ordinary: a profiles row the handle_new_user trigger never created, an RLS
// policy that declined the row, an id that is not the signed-in member's. To
// know, the chain has to end in `.select(...)` and the caller has to COUNT what
// came back — and the two zero-row shapes do not look alike. `.select("id")`
// resolves `{ data: [] }`, and `[]` IS TRUTHY, so `if (!rows)` never fires;
// `.select("id").maybeSingle()` resolves `{ data: null }`. Separately, a FAILED
// supabase-js query also RESOLVES, as `{ data: null, error }`, and no enclosing
// try/catch ever sees it.
//
// Three member-facing surfaces had this live:
//
//   * /account/profile said "Personal information saved." for a write that may
//     have stored nothing (src/components/profile-form.tsx);
//   * /account/settings returned { ok: true } for a directory opt-out that was
//     never stored — the member read the confirmation and stayed listed in
//     /directory and self-verifiable at /verify — and returned `error.message`
//     RAW across the boundary, which CLAUDE.md forbids;
//   * /account/messages discarded the mark-as-read error entirely and flipped
//     the local rows to read anyway, so the panel showed them read while the
//     topbar badge went on counting them, with no action available to the
//     member that could clear it.
//
// tests/member-silent-failures.test.ts owns the READ side of this, but its
// scanner walks only src/app/(portal) and src/app/api/account — it never sees
// src/components/**, which is why all three survived. The scanner in section 3
// below covers the member-facing components.
//
// ── And the dead end ───────────────────────────────────────────────────────
// A member in `under_review` could reach exactly one page, /account/onboarding,
// and the banner that carries the only LINK in the portal chrome was suppressed
// on it. The copy already existed; the shell threw it away. Sections 4 and 5
// hold the way out open.
//
// No jsdom and no react-testing-library (project rule): the pure rules are
// called directly, the banner is a server component invoked as the plain
// function it is, and the client components — which cannot be rendered here —
// are read as source with the Supabase chains parsed out of them.
//
// Every id and name below is synthetic. No real member data appears.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal components are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { extractQueries, blankComments } from "./helpers/supabase-queries";
import {
  rowsChanged,
  writeChangedNothing,
  PROFILE_ROW_MISSING_ERROR,
  DIRECTORY_PREFERENCE_SAVE_ERROR,
  DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
  MESSAGES_MARK_READ_ERROR,
} from "@/lib/write-outcome";
import {
  APPROVAL_GATE_EXEMPT_PATHS,
  accountApprovalState,
  describeAccountApproval,
  isApprovalGateExempt,
  showsApprovalBanner,
  type AccountApprovalState,
} from "@/lib/account-approval";
import { ApprovalStatusBanner } from "@/components/portal/approval-status-banner";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
/** Source with every comment blanked, so a sentence IN a comment proves nothing. */
const code = (rel: string) => blankComments(read(rel));

const PROFILE_FORM = "src/components/profile-form.tsx";
const SETTINGS_ACTION = "src/app/(portal)/account/settings/actions.ts";
const MESSAGES_PANEL = "src/components/messages-panel.tsx";
const PORTAL_SHELL = "src/components/portal/portal-shell.tsx";
const PORTAL_SIDEBAR = "src/components/portal/portal-sidebar.tsx";

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE RULE. Both zero-row shapes answer 0, and `[]` is not truthy here.
// ═══════════════════════════════════════════════════════════════════════════

describe("rowsChanged — how many rows a write actually touched", () => {
  it("counts a .select(...).maybeSingle() that matched nothing as zero", () => {
    expect(rowsChanged(null)).toBe(0);
    expect(rowsChanged(undefined)).toBe(0);
  });

  it("counts an empty .select(\"id\") array as zero, though [] is truthy", () => {
    // The trap this helper exists for: `if (!rows)` is FALSE for `[]`, so a
    // call site testing the array itself reports success for zero rows.
    expect([] as unknown[]).toBeTruthy();
    expect(rowsChanged([])).toBe(0);
  });

  it("counts the rows a .select(\"id\") returned", () => {
    expect(rowsChanged([{ id: "a" }])).toBe(1);
    expect(rowsChanged([{ id: "a" }, { id: "b" }])).toBe(2);
  });

  it("counts a single returned object as one row", () => {
    expect(rowsChanged({ id: "a" })).toBe(1);
  });
});

describe("writeChangedNothing — the question a call site actually has", () => {
  it("is true for both zero-row shapes", () => {
    expect(writeChangedNothing(null)).toBe(true);
    expect(writeChangedNothing([])).toBe(true);
  });

  it("is false once a row came back", () => {
    expect(writeChangedNothing([{ id: "a" }])).toBe(false);
    expect(writeChangedNothing({ id: "a" })).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE COPY. One plain sentence each, and no database word in any of them.
// ═══════════════════════════════════════════════════════════════════════════

describe("the sentences a member reads when a write stored nothing", () => {
  const SENTENCES = {
    PROFILE_ROW_MISSING_ERROR,
    DIRECTORY_PREFERENCE_SAVE_ERROR,
    DIRECTORY_PREFERENCE_ROW_MISSING_ERROR,
    MESSAGES_MARK_READ_ERROR,
  };

  it.each(Object.entries(SENTENCES))("%s names no table, column or provider", (_name, sentence) => {
    expect(sentence).not.toMatch(
      /profiles|directory_opt_out|is_read|sender_role|supabase|postgres|postgrest|row-level|constraint|relation "/i,
    );
  });

  it.each(Object.entries(SENTENCES))("%s claims nothing was saved, not that it was", (_name, sentence) => {
    expect(sentence).toMatch(/could not/i);
    expect(sentence).not.toMatch(/\bsaved\.|\bstored\.|successfully/i);
  });

  it("tells a member whose profile row is missing to reach a human, not to retry", () => {
    // Retrying cannot create the row. "Please try again" would be a loop.
    expect(PROFILE_ROW_MISSING_ERROR).toMatch(/contact ABCAC/i);
    expect(PROFILE_ROW_MISSING_ERROR).not.toMatch(/try again/i);
    expect(DIRECTORY_PREFERENCE_ROW_MISSING_ERROR).toMatch(/contact ABCAC/i);
    expect(DIRECTORY_PREFERENCE_ROW_MISSING_ERROR).not.toMatch(/try again/i);
  });

  it("says the member's own entries are not lost", () => {
    expect(PROFILE_ROW_MISSING_ERROR).toMatch(/nothing you typed has been lost/i);
    expect(MESSAGES_MARK_READ_ERROR).toMatch(/nothing you have sent or received has been lost/i);
  });

  it("tells the opted-out member their listing did NOT change", () => {
    // The harm this whole file is about: reading "You have opted out of the
    // public directory." and staying in /directory and /verify.
    expect(DIRECTORY_PREFERENCE_SAVE_ERROR).toMatch(/has not changed/i);
    expect(DIRECTORY_PREFERENCE_ROW_MISSING_ERROR).toMatch(/has not changed/i);
  });

  it("explains the unread badge the member cannot otherwise clear", () => {
    expect(MESSAGES_MARK_READ_ERROR).toMatch(/unread/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE CALL SITES. An ENUMERATION, so a NEW unchecked member write fails
//    here instead of waiting to be noticed. These are "use client" components
//    and a "use server" action — none can be rendered in a node environment,
//    so each Supabase chain is parsed out of the source and read.
// ═══════════════════════════════════════════════════════════════════════════

/** Every `.from(table)` chain in a file whose leading operation is a write. */
function writeChains(rel: string): { table: string; line: number; text: string }[] {
  return extractQueries(path.join(ROOT, rel))
    .filter((q) => /^\s*\.(update|delete)\(/.test(q.text))
    .map((q) => ({ table: q.table, line: q.line, text: q.text }));
}

const MEMBER_WRITE_SURFACES: { label: string; file: string }[] = [
  { label: "/account/profile — personal information", file: PROFILE_FORM },
  { label: "/account/settings — directory opt-out", file: SETTINGS_ACTION },
  { label: "/account/messages — mark as read", file: MESSAGES_PANEL },
  { label: "/account/onboarding — registration (already fixed; held here)", file: "src/components/onboarding-flow.tsx" },
];

describe("every member-facing UPDATE asks how many rows it changed", () => {
  it("the scanner finds the chains at all", () => {
    // The positive control for every assertion below: if the parse returned
    // nothing, the loops would pass by being empty.
    for (const surface of MEMBER_WRITE_SURFACES) {
      expect(writeChains(surface.file).length).toBeGreaterThan(0);
    }
  });

  it.each(MEMBER_WRITE_SURFACES)("$label ends its write with a .select(...)", ({ file }) => {
    for (const chain of writeChains(file)) {
      expect(chain.text, `${file}:${chain.line} (${chain.table})`).toMatch(/\.select\(/);
    }
  });

  it.each(MEMBER_WRITE_SURFACES)("$label counts the rows instead of trusting a null error", ({ file }) => {
    // `writeChangedNothing` / `rowsChanged` from @/lib/write-outcome, or the
    // `if (!updated)` form the onboarding flow already used.
    expect(code(file)).toMatch(/writeChangedNothing\(|rowsChanged\(|if \(!updated\)/);
  });

  it.each(MEMBER_WRITE_SURFACES)("$label binds the write's error rather than discarding it", ({ file }) => {
    // A failed query RESOLVES as `{ data: null, error }` and no enclosing
    // try/catch sees it, so the only way to know is to destructure `error`.
    expect(code(file)).toMatch(/error(:\s*\w+)?\s*\}\s*=\s*await/);
  });
});

describe("/account/settings — the directory opt-out action", () => {
  const src = code(SETTINGS_ACTION);

  it("no longer returns the Postgres message across the boundary", () => {
    // CLAUDE.md: members see plain messages, never raw database errors.
    expect(src).not.toMatch(/error:\s*error\.message/);
  });

  it("routes the database detail through logAndMask", () => {
    expect(src).toContain('from "@/lib/member-safe-error"');
    expect(src).toContain("logAndMask(");
  });

  it("does not revalidate the settings page on a write that stored nothing", () => {
    // The revalidate has to sit AFTER both refusals, or a page that shows the
    // stale value is re-rendered as though the choice had been taken.
    expect(src.indexOf("writeChangedNothing(")).toBeGreaterThan(-1);
    expect(src.indexOf("revalidatePath(")).toBeGreaterThan(src.indexOf("writeChangedNothing("));
  });
});

describe("/account/messages — mark-as-read, and the promise on the page", () => {
  const panel = code(MESSAGES_PANEL);

  it("trusts only the ids the update returned when flipping the local rows", () => {
    // It used to flip every id it ASKED for, which is what made the panel and
    // the topbar badge disagree.
    expect(panel).toContain("markedIds");
    expect(panel).not.toMatch(/unreadIds\.includes\(x\.id\)/);
  });

  it("tells the member when the rest did not land", () => {
    expect(panel).toContain("MESSAGES_MARK_READ_ERROR");
    expect(panel).toContain("markReadError");
  });

  it("the page still makes the promise this write has to keep", () => {
    const page = read("src/app/(portal)/account/messages/page.tsx");
    expect(page).toMatch(/marked as read automatically/i);
  });

  it("the write that keeps it is the mark-as-read update", () => {
    expect(panel).toMatch(/\.update\(\{ is_read: true \}\)/);
  });

  it("binds that update's error, so the promise can report its own failure", () => {
    expect(panel).toMatch(/error:\s*markError/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE PENDING MEMBER ALWAYS HAS SOMEWHERE TO CLICK.
// ═══════════════════════════════════════════════════════════════════════════

const NOT_APPROVED: Exclude<AccountApprovalState, "approved">[] = [
  "registration_incomplete",
  "under_review",
  "changes_requested",
  "on_hold",
  "unknown",
];

/** Every string the returned element tree would print, plus its hrefs. */
function printed(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 60 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printed(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printed(value, out, depth + 1);
      return out;
    }
  }
  return out;
}

describe("showsApprovalBanner — the rule that used to hide the only link", () => {
  it("shows the under_review banner on /account/onboarding", () => {
    // THE DEAD END. /account/onboarding is the only page the gate lets a
    // pending account open, and this banner was suppressed on exactly it.
    const notice = describeAccountApproval("under_review");
    expect(showsApprovalBanner(notice, "/account/onboarding")).toBe(true);
  });

  it("shows the on_hold and unknown banners on /account/onboarding too", () => {
    for (const state of ["on_hold", "unknown"] as const) {
      expect(showsApprovalBanner(describeAccountApproval(state), "/account/onboarding")).toBe(true);
    }
  });

  it("still skips a banner whose action is the page the member is reading", () => {
    // "Finish registration" and "Update and resubmit" both point at the form
    // directly below them; a link to the current page is the bug in miniature.
    for (const state of ["registration_incomplete", "changes_requested"] as const) {
      const notice = describeAccountApproval(state);
      expect(notice?.actionHref).toBe("/account/onboarding");
      expect(showsApprovalBanner(notice, "/account/onboarding")).toBe(false);
    }
  });

  it("shows every not-approved banner on the rest of the portal", () => {
    for (const state of NOT_APPROVED) {
      expect(showsApprovalBanner(describeAccountApproval(state), "/account")).toBe(true);
    }
  });

  it("says nothing to an approved member", () => {
    expect(showsApprovalBanner(describeAccountApproval("approved"), "/account")).toBe(false);
    expect(showsApprovalBanner(null, "/account/onboarding")).toBe(false);
  });

  it("is the rule the shell actually uses — no second copy of it", () => {
    const shell = code(PORTAL_SHELL);
    expect(shell).toContain("showsApprovalBanner(approval, pathname)");
    // The old path-literal test must not come back.
    expect(shell).not.toContain('pathname !== "/account/onboarding"');
  });
});

describe("where a not-yet-approved member is sent for help", () => {
  it("sends a member awaiting review to /contact, not back to the page they are on", () => {
    expect(describeAccountApproval("under_review")?.actionHref).toBe("/contact");
  });

  it("offers /contact to every state whose own page cannot help", () => {
    for (const state of ["under_review", "on_hold", "unknown"] as const) {
      expect(describeAccountApproval(state)?.actionHref).toBe("/contact");
    }
  });

  it("/contact is a real page", () => {
    expect(() => read("src/app/(site)/contact/page.tsx")).not.toThrow();
  });

  it("/contact is reachable while the account is closed", () => {
    // It is in the (site) route group, and the middleware gates only /account
    // and /admin — so the approval gate never sees it.
    const middleware = code("src/middleware.ts");
    expect(middleware).toContain('path.startsWith("/account") || path.startsWith("/admin")');
    expect("/contact".startsWith("/account")).toBe(false);
    expect("/contact".startsWith("/admin")).toBe(false);
  });

  it("/contact carries a real ABCAC address, phone and email from the repo", () => {
    const page = read("src/app/(site)/contact/page.tsx");
    expect(page).toContain("siteConfig.contact");
    const config = read("src/lib/site-config.ts");
    for (const field of ["phone:", "phoneHref:", "email:", "emailHref:", "addressLine:"]) {
      expect(config).toContain(field);
    }
  });

  it("the banner renders the action as a followable link", () => {
    const notice = describeAccountApproval("under_review")!;
    const tree = ApprovalStatusBanner({ notice });
    const strings = printed(tree);
    expect(strings).toContain("/contact");
    expect(strings.join("\u0000")).toContain("Contact ABCAC");
  });

  it("the banner prints the headline and detail, so the walk read the tree", () => {
    const notice = describeAccountApproval("under_review")!;
    const strings = printed(ApprovalStatusBanner({ notice })).join("\u0000");
    expect(strings).toContain(notice.headline);
    expect(strings).toContain(notice.detail);
  });

  it("a member awaiting review is told they can reach someone meanwhile", () => {
    expect(describeAccountApproval("under_review")?.detail).toMatch(/contact ABCAC/i);
  });

  it("every not-approved state offers an action the member can actually open", () => {
    for (const state of NOT_APPROVED) {
      const notice = describeAccountApproval(state)!;
      const reachable = !notice.actionHref.startsWith("/account") || isApprovalGateExempt(notice.actionHref);
      expect(reachable, `${state} → ${notice.actionHref}`).toBe(true);
      expect(notice.actionLabel.length).toBeGreaterThan(0);
    }
  });

  it("the state a submitted registration lands in is the one that now links out", () => {
    // Ties the copy to the status the onboarding form actually writes.
    const state = accountApprovalState(
      { account_status: "pending", account_submitted_at: "2026-12-01T00:00:00Z" },
      { approvalRequired: true },
    );
    expect(state).toBe("under_review");
    expect(describeAccountApproval(state)?.actionHref).toBe("/contact");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE RESTRICTED SIDEBAR. The gate is a CEILING, not a floor — this pins
//    the decision in the direction it was made, so widening it is deliberate.
// ═══════════════════════════════════════════════════════════════════════════

function restrictedHrefs(): string[] {
  const src = read(PORTAL_SIDEBAR);
  const block = src.slice(src.indexOf("const RESTRICTED_NAV"), src.indexOf("function useActiveHref"));
  return [...block.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
}

describe("the restricted sidebar offers less than the gate allows, on purpose", () => {
  it("offers exactly /account/onboarding", () => {
    expect(restrictedHrefs()).toEqual(["/account/onboarding"]);
  });

  it("does not offer the other two exempt paths", () => {
    // /account/forms starts a certification packet and
    // /account/certification-sync carries a fee; neither is work to invite a
    // member into while their registration may yet be sent back. Widening this
    // is a decision, not a cleanup — change this test with it.
    const offered = new Set(restrictedHrefs());
    expect(offered.has("/account/forms")).toBe(false);
    expect(offered.has("/account/certification-sync")).toBe(false);
  });

  it("the gate still allows the three paths it did — this is the sidebar's choice", () => {
    expect([...APPROVAL_GATE_EXEMPT_PATHS]).toHaveLength(3);
  });
});
