/**
 * Generates src/lib/page-map.generated.ts — the route → source-file index that
 * gives the change-request assistant its view of the codebase.
 *
 * WHY THIS EXISTS
 *   A change request raised from /admin/renewals is only actionable if someone
 *   can find the code behind /admin/renewals. At runtime on Vercel there is no
 *   repository to grep: the server runs a bundle. So the index is built here,
 *   from the real tree, and committed. The assistant reads it and can answer
 *   "that table is drawn by src/app/(admin)/admin/renewals/page.tsx and
 *   src/lib/renewal-pipeline.ts" instead of guessing.
 *
 * WHAT IT RECORDS, per route:
 *   - the route as a member or admin sees it (route groups stripped)
 *   - the page file
 *   - every first-party module that file imports (@/… only), one level deep,
 *     plus one level from each local component it pulls in
 *
 * Run:  npx tsx scripts/build-page-map.ts
 * A test asserts the committed file is in sync with the tree.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..");
const APP = path.join(ROOT, "src", "app");
const OUT = path.join(ROOT, "src", "lib", "page-map.generated.ts");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name === "page.tsx") out.push(full);
  }
  return out;
}

/** "/src/app/(admin)/admin/renewals/page.tsx" → "/admin/renewals" */
function routeOf(file: string): string {
  const rel = path.relative(APP, path.dirname(file)).split(path.sep);
  const parts = rel.filter((p) => p && !(p.startsWith("(") && p.endsWith(")")));
  return "/" + parts.join("/");
}

const IMPORT_RE = /from\s+["'](@\/[^"']+)["']/g;

/** First-party modules a file imports, resolved to real paths under src/. */
function localImports(file: string): string[] {
  if (!existsSync(file)) return [];
  const src = readFileSync(file, "utf8");
  const found = new Set<string>();
  for (const m of Array.from(src.matchAll(IMPORT_RE))) {
    const spec = m[1].replace(/^@\//, "src/");
    for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx", ""]) {
      const candidate = path.join(ROOT, spec + ext);
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        found.add(path.relative(ROOT, candidate).split(path.sep).join("/"));
        break;
      }
    }
  }
  return Array.from(found);
}

/** A readable name for a route, from its last meaningful segment. */
function labelOf(route: string): string {
  const segs = route.split("/").filter(Boolean);
  if (segs.length === 0) return "Home";
  const last = segs[segs.length - 1];
  const human = (s: string) =>
    s.startsWith("[")
      ? "Detail"
      : s.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  if (segs[0] === "admin") {
    return segs.length === 1 ? "Admin dashboard" : `Admin · ${segs.slice(1).map(human).join(" · ")}`;
  }
  if (segs[0] === "account") {
    return segs.length === 1 ? "My account" : `Account · ${segs.slice(1).map(human).join(" · ")}`;
  }
  // A bare "[slug]" leaf would otherwise label /blog/[slug], /store/[slug] and
  // /sign/application/[token] all "Detail", and the pop-out would tell three
  // different pages they have the same name. Carry the parent segment.
  if (last.startsWith("[") && segs.length > 1) {
    return `${human(segs[segs.length - 2])} · Detail`;
  }
  return human(last);
}

const entries = walk(APP)
  .map((file) => {
    const route = routeOf(file);
    const pageFile = path.relative(ROOT, file).split(path.sep).join("/");
    const direct = localImports(file);
    // One more level, but only through components — a page's lib imports are
    // usually leaves, while its components are where the markup actually is.
    const nested = direct
      .filter((f) => f.startsWith("src/components/"))
      .flatMap((f) => localImports(path.join(ROOT, f)));
    const files = Array.from(new Set([pageFile, ...direct, ...nested])).sort();
    return { route, label: labelOf(route), files };
  })
  .sort((a, b) => a.route.localeCompare(b.route));

const body = `/**
 * GENERATED — do not edit by hand.
 * Run \`npx tsx scripts/build-page-map.ts\` after adding or moving a page.
 *
 * Route → the source files behind it. Read by the change-request assistant so
 * a request raised on a page carries the code that draws that page.
 * tests/page-map.test.ts fails if this file drifts from src/app.
 */

export interface PageMapEntry {
  /** The route as the browser shows it, route groups stripped. */
  route: string;
  /** A readable name for the page. */
  label: string;
  /**
   * Repository-relative source files, sorted. NOTE: the page file is NOT
   * reliably first — plain alphabetical order puts a sibling module ahead of
   * it for routes like /admin/approvals (approve-account.ts). Read them
   * through \`pageFiles()\`, which hoists the page file; indexing \`files[0]\`
   * directly will sometimes give you the wrong file.
   */
  files: string[];
}

export const PAGE_MAP: readonly PageMapEntry[] = ${JSON.stringify(entries, null, 2)} as const;
`;

writeFileSync(OUT, body);
console.log(`page map: ${entries.length} routes → ${path.relative(ROOT, OUT)}`);
