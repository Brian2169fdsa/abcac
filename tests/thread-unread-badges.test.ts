// ─────────────────────────────────────────────────────────────────────────────
// THE UNREAD BADGES, AND THE THREE STATES A COUNT CAN BE IN
//
// A member's application thread (migration 076) has no list page: each thread
// lives on its own application. So a badge in the sidebar is the only thing
// that tells a member the administrator has replied, and the only thing that
// tells staff somebody is waiting on a human.
//
// WHICH MAKES THE FAILURE STATE THE WHOLE POINT
//   A count has THREE states, not two: a number, zero, and "we could not
//   count". Before this work the admin layout's `countOf` collapsed the third
//   into the second — supabase-js RESOLVES a failed query, handing back
//   `{ count: null, error }` without throwing, so the `catch` never fired and
//   `count ?? 0` made every read failure look like an empty queue. Staff saw no
//   badge on Account Approvals and had no way to know which it was. That is
//   precisely the pair of states a queue badge exists to tell apart.
//
//   So these tests assert all three, in both directions:
//     a number  -> the number is drawn
//     zero      -> nothing is drawn (the one case where "nothing" is true)
//     failure   -> a dash is drawn, NOT nothing
//
//   And the over-firing direction: a dash on a healthy zero would cry outage on
//   every page load, so the zero case is asserted as firmly as the failure one.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { blankComments } from "./helpers/supabase-queries";
import { PORTAL_NAV } from "@/components/portal/portal-nav-config";

const ADMIN_NAV = blankComments(readFileSync("src/components/admin/admin-nav.tsx", "utf8"));
const ADMIN_LAYOUT = blankComments(readFileSync("src/app/(admin)/admin/layout.tsx", "utf8"));
const PORTAL_SIDEBAR = blankComments(readFileSync("src/components/portal/portal-sidebar.tsx", "utf8"));
const PORTAL_LAYOUT = blankComments(readFileSync("src/app/(portal)/layout.tsx", "utf8"));
const PORTAL_SHELL = blankComments(readFileSync("src/components/portal/portal-shell.tsx", "utf8"));

describe("blanking works", () => {
  it("a sentence that exists only in a comment cannot make these tests pass", () => {
    const raw = readFileSync("src/components/admin/admin-nav.tsx", "utf8");
    expect(raw).toContain("supabase-js resolves a failed query");
    expect(blankComments(raw)).not.toContain("supabase-js resolves a failed query");
  });
});

describe("a failed count is not an empty queue", () => {
  it("countOf binds the query error instead of discarding it", () => {
    expect(ADMIN_LAYOUT).toContain("const { count, error } = await q;");
  });

  it("countOf returns null on a resolved query error, not 0", () => {
    // The two returns that matter, in order: null for the error, then the
    // genuine count. `count ?? 0` on its own was the bug.
    const errorBranch = ADMIN_LAYOUT.indexOf("if (error) {");
    const nullReturn = ADMIN_LAYOUT.indexOf("return null;", errorBranch);
    const zeroReturn = ADMIN_LAYOUT.indexOf("return count ?? 0;");
    expect(errorBranch).toBeGreaterThan(-1);
    expect(nullReturn).toBeGreaterThan(errorBranch);
    expect(zeroReturn).toBeGreaterThan(nullReturn);
  });

  it("the thrown-fault catch also returns null, and logs rather than swallowing", () => {
    expect(ADMIN_LAYOUT).toContain("} catch (error) {");
    expect(ADMIN_LAYOUT).not.toContain("} catch {\n    return 0;");
  });

  it("every count failure reaches the log through logAndMask", () => {
    expect(ADMIN_LAYOUT).toContain('logAndMask(`admin/layout:count:${table}`');
  });

  it("the type admits null, so a future caller cannot quietly re-flatten it", () => {
    const nav = readFileSync("src/components/admin/admin-nav.tsx", "utf8");
    const type = nav.slice(nav.indexOf("export type AdminCounts"), nav.indexOf("type CountKey"));
    for (const key of ["approvals", "documents", "ceus", "requests", "testing", "messages"]) {
      expect(type).toContain(`${key}: number | null;`);
    }
  });

  // One failed count among three summed into one badge must not be absorbed by
  // the two that worked: 0 + 0 + null reads as 0 and hides the failure.
  it("the three request queues report a failure rather than summing around it", () => {
    expect(ADMIN_LAYOUT).toContain("requests: sumOrNull([ncReq, verReq, recReq])");
    expect(ADMIN_LAYOUT).toContain('parts.some((p) => p === null)) return null');
  });
});

describe("what each badge state draws", () => {
  // Each side names its own parameter, so the null check is spelled differently
  // in each file; the fixture carries the spelling rather than guessing it.
  for (const [label, src, nullCheck] of [
    ["the admin nav", ADMIN_NAV, "n === null"],
    ["the portal sidebar", PORTAL_SIDEBAR, "count === null"],
  ] as const) {
    describe(label, () => {
      it("draws a dash for a failed count", () => {
        expect(src).toContain(nullCheck);
        expect(src).toContain('aria-label="count unavailable"');
        expect(src).toContain("—");
      });

      // The over-firing direction. A dash on a healthy zero would announce an
      // outage on every page load.
      it("draws NOTHING for a genuine zero", () => {
        expect(src).toMatch(/<\s*1\)\s*return null|< 1\) return null/);
      });

      it("checks the null state BEFORE the falsy check, or null would fall into zero", () => {
        const nullAt = src.indexOf(nullCheck);
        const falsyAt = src.indexOf("< 1) return null");
        expect(nullAt).toBeGreaterThan(-1);
        expect(falsyAt).toBeGreaterThan(nullAt);
      });
    });
  }

  it("an item with no count key gets undefined, not 0 — those are now different", () => {
    expect(ADMIN_NAV).toContain("t.count ? counts[t.count] : undefined");
  });
});

describe("the admin console shows who is waiting on a human", () => {
  it("counts unread member turns with the shared counter, not a hand-rolled query", () => {
    expect(ADMIN_LAYOUT).toContain("countUnreadForAdmin(sb)");
    expect(ADMIN_LAYOUT).toContain("messages: messages.ok ? messages.count : null");
  });

  it("puts the count on Applications, where the threads are answered", () => {
    expect(ADMIN_NAV).toContain('{ label: "Applications", href: "/admin/applications", count: "messages" }');
  });
});

describe("the member sees that ABCAC replied", () => {
  it("counts the member's unread replies with the shared counter", () => {
    // Two SCOPED counts now, not one total. Exam threads became reachable for
    // the member, and a single total would park an exam reply's count on
    // Application Status, where opening the page clears nothing — so the badge
    // would never go away. Each count is narrowed to the threads its own page
    // owns. See tests/member-testing-thread.test.ts for the counter itself.
    expect(PORTAL_LAYOUT).toContain('countUnreadForMember(supabase, userId, "application")');
    expect(PORTAL_LAYOUT).toContain('countUnreadForMember(supabase, userId, "testing_request")');
    expect(PORTAL_LAYOUT).toContain("appUnread.ok ? appUnread.count : null");
    expect(PORTAL_LAYOUT).toContain("examUnread.ok ? examUnread.count : null");
    // The unscoped call is what this replaced; it must not come back.
    expect(PORTAL_LAYOUT).not.toContain("countUnreadForMember(supabase, userId)");
  });

  it("starts as undefined, not 0 — the layout has not checked yet", () => {
    expect(PORTAL_LAYOUT).toContain("let applicationThreadUnread: number | null | undefined = undefined;");
    expect(PORTAL_LAYOUT).not.toContain("let applicationThreadUnread = 0");
  });

  it("hangs each badge off the page that can clear it", () => {
    const items = PORTAL_NAV.flatMap((group) => group.items);
    const badged = items.filter((item) => item.badge);
    expect(badged.map((item) => [item.href, item.badge])).toEqual([
      ["/account/applications", "applicationThreads"],
      ["/account/testing", "testingThreads"],
    ]);
  });

  // The count is keyed, not matched on a URL, so renaming the route cannot
  // silently drop the badge.
  it("names the badge by key rather than by matching a path in the sidebar", () => {
    expect(PORTAL_SIDEBAR).not.toContain('"/account/applications"');
    expect(PORTAL_SIDEBAR).toContain("badges?.[item.badge]");
  });

  it("gives the badge to the first item for a shared href only", () => {
    expect(PORTAL_SIDEBAR).toContain("item.badge && firstForHref ? badges?.[item.badge] : undefined");
  });

  // The drawer IS the sidebar on a phone. A badge only the desktop shows is a
  // badge most members never see.
  it("passes the count to the mobile drawer as well as the fixed sidebar", () => {
    const occurrences =
      PORTAL_SHELL.split(
        "badges={{ applicationThreads: applicationThreadUnread, testingThreads: testingThreadUnread }}",
      ).length - 1;
    expect(occurrences).toBe(2);
    expect(PORTAL_SHELL.split("<PortalSidebar").length - 1).toBe(2);
  });
});
