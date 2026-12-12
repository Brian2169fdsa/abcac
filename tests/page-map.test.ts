// ---------------------------------------------------------------------------
// src/lib/page-map.generated.ts against the real src/app tree.
//
// The page map is a build artefact: scripts/build-page-map.ts walks src/app and
// commits the result, because on Vercel there is no repository to grep at
// request time. Nothing forces it to be regenerated — add a page, forget the
// script, and the map is quietly stale.
//
// A stale map is the failure mode worth guarding: the change-request assistant
// reads it to say "that table is drawn by …". When it is stale the assistant
// does not say "I don't know" — it names the wrong file, confidently, and the
// request gets triaged against code that has nothing to do with it.
//
// So this test re-derives the route set from the tree the way the generator
// does (walk for page.tsx, strip `(group)` segments) and demands the committed
// map cover exactly that set. The generator itself is not imported: it writes
// the file on import, which would make running the tests regenerate the thing
// under test.
// ---------------------------------------------------------------------------

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { PAGE_MAP, type PageMapEntry } from "@/lib/page-map.generated";

const ROOT = path.join(__dirname, "..");
const APP = path.join(ROOT, "src", "app");

/** Every page.tsx under src/app, as absolute paths. */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name === "page.tsx") out.push(full);
  }
  return out;
}

/** "src/app/(admin)/admin/renewals/page.tsx" → "/admin/renewals" — the generator's rule. */
function routeOf(file: string): string {
  const rel = path.relative(APP, path.dirname(file)).split(path.sep);
  const parts = rel.filter((p) => p && !(p.startsWith("(") && p.endsWith(")")));
  return "/" + parts.join("/");
}

/** Repository-relative, forward-slashed, as the generated file records paths. */
function repoRelative(file: string): string {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

const PAGE_FILES = walk(APP);
const ROUTES_ON_DISK = PAGE_FILES.map(routeOf);
const ENTRY_FOR = new Map<string, PageMapEntry>(PAGE_MAP.map((e) => [e.route, e]));

describe("the committed page map is in sync with src/app", () => {
  it("found pages to compare against (the walk itself works)", () => {
    expect(PAGE_FILES.length).toBeGreaterThan(50);
    expect(ROUTES_ON_DISK).toContain("/");
    expect(ROUTES_ON_DISK).toContain("/admin/members/[id]");
  });

  it("covers exactly the routes the tree has — no missing, no stale", () => {
    const onDisk = Array.from(new Set(ROUTES_ON_DISK)).sort();
    const inMap = PAGE_MAP.map((e) => e.route).sort();

    // Reported separately so a failure says which way it drifted; whoever hits
    // this runs `npx tsx scripts/build-page-map.ts`.
    expect(onDisk.filter((r) => !inMap.includes(r)), "pages added without regenerating the map").toEqual([]);
    expect(inMap.filter((r) => !onDisk.includes(r)), "routes in the map that no longer exist").toEqual([]);
    expect(inMap).toEqual(onDisk);
  });

  it("route groups are stripped, so every route is what the browser shows", () => {
    for (const entry of PAGE_MAP) {
      expect(entry.route, entry.route).not.toMatch(/[()]/);
      expect(entry.route.startsWith("/"), entry.route).toBe(true);
      expect(entry.route, entry.route).not.toMatch(/\/\//); // no doubled slash
      if (entry.route !== "/") expect(entry.route, entry.route).not.toMatch(/\/$/);
    }
    // The three groups really are in play — otherwise the stripping is untested.
    const groups = new Set(PAGE_FILES.map((f) => /\(([^)]+)\)/.exec(repoRelative(f))?.[1]).filter(Boolean));
    expect(groups).toEqual(new Set(["site", "portal", "admin"]));
  });

  it("has one entry per route and no duplicates", () => {
    expect(ENTRY_FOR.size).toBe(PAGE_MAP.length);
  });
});

describe("every entry points at files that exist", () => {
  it("no entry is empty", () => {
    for (const entry of PAGE_MAP) {
      expect(entry.files.length, entry.route).toBeGreaterThan(0);
      expect(entry.label.trim(), entry.route).not.toBe("");
    }
  });

  it("every path is repository-relative and on disk", () => {
    const missing: string[] = [];
    for (const entry of PAGE_MAP) {
      for (const file of entry.files) {
        expect(file, `${entry.route}: ${file}`).toMatch(/^src\//);
        expect(file, `${entry.route}: ${file}`).not.toMatch(/\\|\.\.|^\//);
        if (!existsSync(path.join(ROOT, file))) missing.push(`${entry.route} → ${file}`);
      }
    }
    // A path the assistant quotes that is not there is worse than no path:
    // whoever acts on the request goes looking for a file that was renamed.
    expect(missing, "files named in the page map that are not on disk").toEqual([]);
  });

  it("lists no file twice within an entry", () => {
    for (const entry of PAGE_MAP) {
      expect(new Set(entry.files).size, entry.route).toBe(entry.files.length);
    }
  });
});

describe("every entry includes its own page.tsx", () => {
  it("and it is the page.tsx that produces that route", () => {
    for (const entry of PAGE_MAP) {
      const pageFiles = entry.files.filter((f) => f.endsWith("/page.tsx"));
      expect(pageFiles.length, `${entry.route} names ${pageFiles.length} page files`).toBe(1);
      // The page file must map back to this route, not merely be some page.
      expect(routeOf(path.join(ROOT, pageFiles[0])), entry.route).toBe(entry.route);
    }
  });

  it("the page file on disk for each route is the one the entry records", () => {
    for (const file of PAGE_FILES) {
      const entry = ENTRY_FOR.get(routeOf(file));
      expect(entry, `no page-map entry for ${repoRelative(file)}`).toBeDefined();
      expect(entry?.files, routeOf(file)).toContain(repoRelative(file));
    }
  });

  it("the page file is not relied on to sort first — some entries sort it later", () => {
    // The generated file's own comment says "the page file first after sorting",
    // and that is not true: an entry whose page sits in a directory with a
    // server-action module gets that module first (e.g. /admin/approvals starts
    // with src/app/(admin)/admin/approvals/approve-account.ts). Nothing should
    // read files[0] as the page; pageFiles() in change-request-pages.ts hoists
    // it instead, and tests/change-request-pages.test.ts covers that. Pinned
    // here so the stale comment is on the record.
    const sortedLater = PAGE_MAP.filter((e) => !e.files[0].endsWith("/page.tsx"));
    expect(sortedLater.length).toBeGreaterThan(0);
  });
});

describe("what the map records about a page", () => {
  it("a page's imports are first-party source files only", () => {
    for (const entry of PAGE_MAP) {
      for (const file of entry.files) {
        expect(file, file).toMatch(/^src\/(app|components|lib|hooks)\//);
        expect(file, file).toMatch(/\.(ts|tsx)$/);
        expect(file, file).not.toMatch(/node_modules/);
      }
    }
  });

  it("the pages that matter to this feature carry the modules behind them", () => {
    // Spot-check with real routes: an entry that held only its page file would
    // satisfy every test above while telling the assistant nothing useful.
    const renewals = ENTRY_FOR.get("/admin/renewals");
    expect(renewals).toBeDefined();
    expect(renewals!.files.some((f) => f.startsWith("src/lib/"))).toBe(true);

    const home = ENTRY_FOR.get("/");
    expect(home!.files).toContain("src/app/(site)/page.tsx");
    expect(home!.files.some((f) => f.startsWith("src/components/"))).toBe(true);

    // Over the whole map, most entries reach past their own page file.
    const withImports = PAGE_MAP.filter((e) => e.files.length > 1).length;
    expect(withImports).toBeGreaterThan(PAGE_MAP.length / 2);
  });

  it("labels say which surface a route belongs to", () => {
    expect(ENTRY_FOR.get("/")?.label).toBe("Home");
    expect(ENTRY_FOR.get("/admin")?.label).toBe("Admin dashboard");
    expect(ENTRY_FOR.get("/account")?.label).toBe("My account");
    for (const entry of PAGE_MAP) {
      if (entry.route.startsWith("/admin/")) expect(entry.label, entry.route).toMatch(/^Admin · /);
      if (entry.route.startsWith("/account/")) expect(entry.label, entry.route).toMatch(/^Account · /);
      expect(entry.label, entry.route).not.toMatch(/\[|\]/); // no raw [id] in a label
    }
  });

  it("a dynamic segment carries its parent's name, so no two pages share a label", () => {
    // A bare "[slug]" leaf used to label /blog/[slug], /store/[slug] and
    // /sign/application/[token] all "Detail" — the pop-out would have told
    // three different pages they were called the same thing, and a request
    // raised on one would have been indistinguishable from the others.
    const bare = PAGE_MAP.filter((e) => e.label === "Detail").map((e) => e.route);
    expect(bare).toEqual([]);

    const labels = PAGE_MAP.map((e) => e.label);
    expect(new Set(labels).size, `duplicate labels: ${
      labels.filter((l, i) => labels.indexOf(l) !== i).join(", ")
    }`).toBe(labels.length);
  });
});
