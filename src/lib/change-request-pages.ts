/**
 * Matching a LIVE pathname to the page that drew it.
 *
 * The browser reports /admin/members/3f9c…; the page map holds
 * /admin/members/[id]. This file is the one place that bridges the two, so the
 * widget, the API route and the triage console all resolve a path the same way.
 *
 * Pure: no React, no Supabase, no `process`. Safe in a client component.
 */
import { PAGE_MAP, type PageMapEntry } from "@/lib/page-map.generated";

export type { PageMapEntry };
export { PAGE_MAP };

/** Split a path into segments, dropping the query string and trailing slash. */
function segments(pathname: string): string[] {
  const clean = pathname.split("?")[0].split("#")[0];
  return clean.split("/").filter(Boolean);
}

/**
 * The page-map entry for a live pathname, or null.
 *
 * Exact routes win over dynamic ones: /admin/content/facts is a real page and
 * must not be served by /admin/content/[id] just because the latter also has
 * three segments. Among dynamic matches the one with the fewest `[param]`
 * segments wins, which is the same specificity rule Next.js itself applies.
 */
export function findPage(pathname: string): PageMapEntry | null {
  const want = segments(pathname);

  let best: PageMapEntry | null = null;
  let bestParams = Number.POSITIVE_INFINITY;

  for (const entry of PAGE_MAP) {
    const have = segments(entry.route);
    if (have.length !== want.length) continue;

    let params = 0;
    let ok = true;
    for (let i = 0; i < have.length; i++) {
      const seg = have[i];
      if (seg.startsWith("[")) {
        params++;
        // A catch-all or an empty live segment matches nothing useful.
        if (!want[i]) { ok = false; break; }
      } else if (seg !== want[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (params < bestParams) {
      best = entry;
      bestParams = params;
      if (params === 0) break; // exact match — nothing can beat it
    }
  }

  return best;
}

/** The readable name of a page, falling back to the path itself. */
export function pageLabel(pathname: string): string {
  return findPage(pathname)?.label ?? pathname;
}

/**
 * The source files behind a page, capped. The cap matters: this list goes into
 * a model prompt, and a page that imports forty modules would crowd out the
 * request itself. The page file sorts first within its directory, and the
 * remainder are the modules it imports.
 */
export function pageFiles(pathname: string, limit = 14): string[] {
  const entry = findPage(pathname);
  if (!entry) return [];
  const pageFile = entry.files.find((f) => f.endsWith("/page.tsx"));
  const rest = entry.files.filter((f) => f !== pageFile);
  return [...(pageFile ? [pageFile] : []), ...rest].slice(0, limit);
}

/**
 * A compact description of the current page for a model prompt: the route, its
 * name, and the files behind it. Plain text, because it is pasted into a system
 * prompt rather than parsed.
 */
export function describePage(pathname: string): string {
  const entry = findPage(pathname);
  if (!entry) {
    return `Route: ${pathname}\n(This route is not in the page map — it may be a new page, an API route, or a redirect.)`;
  }
  const files = pageFiles(pathname);
  return [
    `Route: ${entry.route}`,
    `Page name: ${entry.label}`,
    files.length ? `Source files behind this page:\n${files.map((f) => `  - ${f}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
