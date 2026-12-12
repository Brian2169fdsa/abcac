import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  ACCOUNT_STATUSES,
  APPROVAL_GATE_EXEMPT_PATHS,
  CHECKOUT_ENFORCES_APPROVAL,
  accountApprovalState,
  approvalRequired,
  describeAccountApproval,
  isApprovalGateExempt,
} from "@/lib/account-approval";

const ROOT = path.resolve(__dirname, "..");

describe("approvalRequired", () => {
  it("is on unless the env var is exactly \"false\"", () => {
    expect(approvalRequired(undefined)).toBe(true);
    expect(approvalRequired("")).toBe(true);
    expect(approvalRequired("true")).toBe(true);
    // A typo must not quietly open the portal to unapproved accounts.
    expect(approvalRequired("FALSE")).toBe(true);
    expect(approvalRequired("0")).toBe(true);
    expect(approvalRequired("false")).toBe(false);
  });
});

describe("accountApprovalState", () => {
  const on = { approvalRequired: true };

  it("reads approved as approved", () => {
    expect(accountApprovalState({ account_status: "approved" }, on)).toBe("approved");
  });

  it("separates a pending signup that has not submitted from one awaiting review", () => {
    expect(accountApprovalState({ account_status: "pending", account_submitted_at: null }, on)).toBe(
      "registration_incomplete",
    );
    expect(
      accountApprovalState({ account_status: "pending", account_submitted_at: "2026-11-02T18:00:00Z" }, on),
    ).toBe("under_review");
  });

  it("reads rejected as changes requested", () => {
    expect(accountApprovalState({ account_status: "rejected" }, on)).toBe("changes_requested");
  });

  it("treats an unexpected status as on hold, never as approved", () => {
    expect(accountApprovalState({ account_status: "suspended" }, on)).toBe("on_hold");
    expect(accountApprovalState({ account_status: "" }, on)).toBe("on_hold");
  });

  it("covers every status the app is allowed to write", () => {
    for (const status of ACCOUNT_STATUSES) {
      expect(accountApprovalState({ account_status: status }, on)).not.toBe("on_hold");
    }
  });

  it("defaults a profile it cannot read to approved, so the portal is never wrongly walled off", () => {
    expect(accountApprovalState(null, on)).toBe("approved");
    expect(accountApprovalState({}, on)).toBe("approved");
  });

  it("is approved for everyone when the approval gate is switched off", () => {
    expect(
      accountApprovalState({ account_status: "pending", account_submitted_at: null }, { approvalRequired: false }),
    ).toBe("approved");
    expect(accountApprovalState({ account_status: "rejected" }, { approvalRequired: false })).toBe("approved");
  });
});

describe("describeAccountApproval — what the member is shown", () => {
  it("says nothing to an approved member", () => {
    expect(describeAccountApproval("approved")).toBeNull();
  });

  it("tells a submitted account it is under review", () => {
    const notice = describeAccountApproval("under_review");
    expect(notice?.headline).toMatch(/awaiting ABCAC approval/i);
    expect(notice?.label).toBe("Awaiting ABCAC approval");
  });

  it("points a member awaiting review at a human, not back at the page they are on", () => {
    // /account/onboarding is the ONLY portal page the approval gate lets a
    // pending account open, and the panel there replaces the form with a status
    // message — so an action pointing at it was a link to the current page that
    // showed none of what was submitted. tests/member-write-truth.test.ts holds
    // the rest of the route out (the banner is no longer hidden there).
    expect(describeAccountApproval("under_review")?.actionHref).toBe("/contact");
  });

  it("does not tell a rejected account it is awaiting approval", () => {
    const notice = describeAccountApproval("changes_requested");
    expect(notice?.label).toBe("Changes needed");
    expect(notice?.headline).not.toMatch(/awaiting/i);
    expect(notice?.detail).toMatch(/resubmit/i);
  });

  it("passes the staff note through to the member when there is one", () => {
    const notice = describeAccountApproval("changes_requested", {
      reviewNotes: "Your CADAC number does not match our roster.",
    });
    expect(notice?.detail).toContain("Your CADAC number does not match our roster.");
  });

  it("asks an unsubmitted registration to be finished", () => {
    const notice = describeAccountApproval("registration_incomplete");
    expect(notice?.actionLabel).toBe("Finish registration");
    expect(notice?.tone).toBe("info");
  });

  it("sends an on-hold account to ABCAC rather than guessing why", () => {
    const notice = describeAccountApproval("on_hold");
    expect(notice?.actionHref).toBe("/contact");
  });

  it("never shows the member a raw status value or a database word", () => {
    for (const state of ["registration_incomplete", "under_review", "changes_requested", "on_hold"] as const) {
      const notice = describeAccountApproval(state)!;
      const copy = `${notice.headline} ${notice.detail} ${notice.label}`;
      expect(copy).not.toMatch(/account_status|profiles|supabase|postgres|constraint|null/i);
    }
  });
});

describe("the approval gate — what a pending account may reach", () => {
  it("exempts exactly the three paths the middleware lets a pending account open", () => {
    expect([...APPROVAL_GATE_EXEMPT_PATHS]).toEqual([
      "/account/onboarding",
      "/account/certification-sync",
      "/account/forms",
    ]);
  });

  it("matches exact paths only", () => {
    expect(isApprovalGateExempt("/account/forms")).toBe(true);
    expect(isApprovalGateExempt("/account/forms/extra")).toBe(false);
    expect(isApprovalGateExempt("/account")).toBe(false);
    expect(isApprovalGateExempt("/account/ceus")).toBe(false);
    expect(isApprovalGateExempt("/account/payments")).toBe(false);
    expect(isApprovalGateExempt("/account/settings")).toBe(false);
  });

  it("is the list the middleware actually uses — no second copy of the rule", () => {
    const middleware = readFileSync(path.join(ROOT, "src", "middleware.ts"), "utf8");
    expect(middleware).toContain("isApprovalGateExempt(path)");
    // The old inline copy of the exempt list must not come back.
    expect(middleware).not.toContain("isPublicPortalFeature");
  });
});

describe("paying while pending — today's enforcement, recorded", () => {
  // The Stripe checkout route requires a signed-in member and nothing else, so a
  // pending account can pay. Whether ABCAC wants that is an open policy
  // question; this test only keeps the recorded fact honest. If someone adds the
  // approval check to the route, flip CHECKOUT_ENFORCES_APPROVAL to true.
  it("agrees with the checkout route about whether account_status is checked", () => {
    const route = readFileSync(
      path.join(ROOT, "src", "app", "api", "stripe", "checkout", "route.ts"),
      "utf8",
    );
    expect(/account_status/.test(route)).toBe(CHECKOUT_ENFORCES_APPROVAL);
  });
});

describe("the restricted sidebar only offers what the gate allows", () => {
  it("links no path that would bounce the member back to onboarding", () => {
    const src = readFileSync(path.join(ROOT, "src", "components", "portal", "portal-sidebar.tsx"), "utf8");
    const block = src.slice(src.indexOf("const RESTRICTED_NAV"), src.indexOf("function useActiveHref"));
    const hrefs = [...block.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect(isApprovalGateExempt(href)).toBe(true);
  });
});

describe("the auth pages carry the logo and a way back to the site", () => {
  it.each(["login", "signup", "forgot"])("/%s renders AuthPageHeader", (page) => {
    const src = readFileSync(path.join(ROOT, "src", "app", page, "page.tsx"), "utf8");
    expect(src).toContain("<AuthPageHeader />");
  });

  it("the header is the ABCAC logo linked home plus a Back to site link", () => {
    const src = readFileSync(path.join(ROOT, "src", "components", "auth-page-header.tsx"), "utf8");
    expect(src).toContain("BrandLogo");
    expect(src).toContain("Back to site");
    expect(src).toContain('href="/"');
  });
});
