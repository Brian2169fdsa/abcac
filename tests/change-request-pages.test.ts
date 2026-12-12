// ---------------------------------------------------------------------------
// findPage and friends, against the LIVE page map.
//
// The widget reports the pathname the browser is on; the map holds Next.js
// routes. Everything here is about that gap, and the tests use real routes out
// of src/lib/page-map.generated.ts rather than invented ones — a test built on
// a route that does not exist proves nothing about the resolver.
//
// The case that matters most is exact-beats-dynamic. /admin/content/[id] and
// /admin/content/facts are both three segments long, so a resolver that takes
// the first structural match hands the assistant the wrong page file and the
// request gets triaged against the wrong screen.
// ---------------------------------------------------------------------------

import { describe, it, expect } from "vitest";

import { PAGE_MAP, describePage, findPage, pageFiles, pageLabel } from "@/lib/change-request-pages";

const ROUTES = PAGE_MAP.map((e) => e.route);

/** Static routes that a dynamic sibling of the same shape could swallow. */
const COLLISIONS = PAGE_MAP.filter((e) => e.route.includes("["))
  .flatMap((dynamic) => {
    const segs = dynamic.route.split("/").filter(Boolean);
    const parent = segs.slice(0, -1).join("/");
    return PAGE_MAP.filter(
      (other) =>
        !other.route.includes("[") &&
        other.route.split("/").filter(Boolean).length === segs.length &&
        other.route.split("/").filter(Boolean).slice(0, -1).join("/") === parent,
    ).map((exact) => ({ exact: exact.route, dynamic: dynamic.route }));
  });

const UUID = "3f9c1f8e-1a2b-4c3d-9e8f-0a1b2c3d4e5f";

describe("exact routes beat dynamic ones", () => {
  it("the live map really does contain collisions of this shape", () => {
    // If this ever reaches zero the rest of this block is vacuous, and the
    // resolver's hardest case has stopped being exercised.
    expect(COLLISIONS.length).toBeGreaterThan(0);
    expect(COLLISIONS).toEqual([
      // /account/testing/[id] (the member's exam thread) sits beside
      // /account/testing/checkout. Next resolves the static segment first and
      // so does findPage — "each collision resolves to the static page from
      // both directions" below proves it for this pair too.
      { exact: "/account/testing/checkout", dynamic: "/account/testing/[id]" },
      { exact: "/admin/content/facts", dynamic: "/admin/content/[id]" },
      { exact: "/admin/content/list", dynamic: "/admin/content/[id]" },
      { exact: "/admin/content/settings", dynamic: "/admin/content/[id]" },
      { exact: "/admin/content/topics", dynamic: "/admin/content/[id]" },
    ]);
  });

  it("/admin/content/facts is the facts page, not /admin/content/[id]", () => {
    const entry = findPage("/admin/content/facts");
    expect(entry?.route).toBe("/admin/content/facts");
    expect(entry?.files.some((f) => f.includes("/admin/content/facts/"))).toBe(true);
    expect(entry?.files.some((f) => f.includes("/admin/content/[id]/"))).toBe(false);
  });

  it("every static route in the map resolves to itself", () => {
    // The general form of the same claim: no dynamic entry may shadow a real
    // page, whatever order the generated file happens to be in.
    for (const route of ROUTES.filter((r) => !r.includes("["))) {
      expect(findPage(route)?.route, route).toBe(route);
    }
  });

  it("each collision resolves to the static page from both directions", () => {
    for (const { exact, dynamic } of COLLISIONS) {
      expect(findPage(exact)?.route, exact).toBe(exact);
      expect(findPage(`${exact}?tab=all#top`)?.route, exact).toBe(exact);
      expect(findPage(dynamic.replace(/\[[^\]]+\]$/, UUID))?.route, dynamic).toBe(dynamic);
    }
  });
});

describe("a live path with an id in it finds the dynamic route", () => {
  it("/admin/members/<uuid> → /admin/members/[id]", () => {
    const entry = findPage(`/admin/members/${UUID}`);
    expect(entry?.route).toBe("/admin/members/[id]");
    expect(entry?.files).toContain("src/app/(admin)/admin/members/[id]/page.tsx");
  });

  it("every dynamic route in the map matches a plausible live path", () => {
    for (const route of ROUTES.filter((r) => r.includes("["))) {
      const live = route.replace(/\[[^\]]+\]/g, UUID);
      expect(findPage(live)?.route, live).toBe(route);
    }
  });

  it("an id-shaped segment does not drag the resolver up or down a level", () => {
    expect(findPage(`/admin/members/${UUID}/anything`)).toBeNull();
    expect(findPage("/admin/members")?.route).toBe("/admin/members");
    expect(findPage(`/admin/finance/payments/${UUID}`)?.route).toBe("/admin/finance/payments/[id]");
    // The parent of that payment route is not itself a page.
    expect(findPage("/admin/finance/payments")).toBeNull();
  });
});

describe("the shapes a browser actually reports", () => {
  it("ignores the query string and the hash", () => {
    expect(findPage("/admin/renewals?status=due")?.route).toBe("/admin/renewals");
    expect(findPage("/admin/renewals#table")?.route).toBe("/admin/renewals");
    expect(findPage("/admin/renewals?status=due#table")?.route).toBe("/admin/renewals");
    expect(findPage("/account/invoices?page=2&sort=date")?.route).toBe("/account/invoices");
  });

  it("a trailing slash does not change the answer", () => {
    expect(findPage("/admin/renewals/")?.route).toBe("/admin/renewals");
    expect(findPage("/admin/content/facts/")?.route).toBe("/admin/content/facts");
    expect(findPage("/")?.route).toBe("/");
    expect(findPage("//admin//renewals//")?.route).toBe("/admin/renewals");
  });

  it("an unknown path returns null, and pageLabel falls back to the path", () => {
    for (const unknown of ["/admin/nope", "/api/change-requests", "/admin/members/x/y/z", "/totally/made/up"]) {
      expect(findPage(unknown), unknown).toBeNull();
      expect(pageLabel(unknown), unknown).toBe(unknown);
      expect(pageFiles(unknown), unknown).toEqual([]);
    }
  });

  it("a known path gets the map's label, not the path", () => {
    expect(pageLabel("/admin/renewals")).toBe("Admin · Renewals");
    expect(pageLabel("/admin/renewals?status=due")).toBe("Admin · Renewals");
    expect(pageLabel("/")).toBe("Home");
    expect(pageLabel(`/admin/members/${UUID}`)).toBe("Admin · Members · Detail");
  });
});

describe("pageFiles", () => {
  it("puts the page file first even when the entry does not sort it first", () => {
    // /admin/approvals has a server-action module in the same directory, which
    // sorts ahead of page.tsx in the generated entry. The hoist is the point.
    const entry = PAGE_MAP.find((e) => e.route === "/admin/approvals");
    expect(entry?.files[0]).not.toMatch(/\/page\.tsx$/);
    expect(pageFiles("/admin/approvals")[0]).toBe("src/app/(admin)/admin/approvals/page.tsx");
  });

  it("puts the page file first for every route in the map", () => {
    for (const route of ROUTES) {
      const files = pageFiles(route);
      expect(files.length, route).toBeGreaterThan(0);
      expect(files[0], route).toMatch(/\/page\.tsx$/);
      // And it is listed once, not hoisted into a duplicate.
      expect(new Set(files).size, route).toBe(files.length);
    }
  });

  it("respects the cap, and keeps the page file inside it", () => {
    const biggest = [...PAGE_MAP].sort((a, b) => b.files.length - a.files.length)[0];
    expect(biggest.files.length).toBeGreaterThan(14); // the cap is reachable on a real page
    expect(pageFiles(biggest.route)).toHaveLength(14);
    expect(pageFiles(biggest.route, 3)).toHaveLength(3);
    expect(pageFiles(biggest.route, 3)[0]).toMatch(/\/page\.tsx$/);
    expect(pageFiles(biggest.route, 1)).toEqual([pageFiles(biggest.route)[0]]);
    for (const route of ROUTES) expect(pageFiles(route).length, route).toBeLessThanOrEqual(14);
  });

  it("drops nothing but the overflow — the kept files are the entry's own", () => {
    const entry = PAGE_MAP.find((e) => e.route === "/admin/renewals")!;
    for (const file of pageFiles("/admin/renewals")) expect(entry.files).toContain(file);
  });
});

describe("describePage", () => {
  it("names the route, the page and the files behind it", () => {
    const text = describePage("/admin/renewals?status=due");
    expect(text).toContain("Route: /admin/renewals"); // the matched route, not the raw path
    expect(text).toContain("Page name: Admin · Renewals");
    expect(text).toContain("src/app/(admin)/admin/renewals/page.tsx");
    expect(text).not.toContain("?status=due");
    expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it("an unknown route still returns usable text and never throws", () => {
    const text = describePage("/api/change-requests");
    expect(text).toContain("/api/change-requests");
    expect(text).toMatch(/not in the page map/i);
    expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it("never throws, whatever the path looks like", () => {
    const paths = ["", "/", "?", "#", "///", "/admin/content/facts/", `/admin/members/${UUID}`, "/a".repeat(300)];
    for (const path of paths) {
      expect(() => describePage(path), JSON.stringify(path)).not.toThrow();
      expect(describePage(path).length, JSON.stringify(path)).toBeGreaterThan(0);
    }
  });

  it("is readable for every route in the map", () => {
    for (const route of ROUTES) {
      const text = describePage(route);
      expect(text, route).toContain(`Route: ${route}`);
      expect(text, route).not.toMatch(/undefined|\[object/);
    }
  });
});
