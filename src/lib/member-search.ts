// ABCAC — member search: one query builder for the admin search page and the
// AI Agent's `find_member` tool, so both find the same people.
//
// Two bugs this fixes
// ───────────────────
// 1. FULL NAMES DIDN'T MATCH. The old filter was
//
//      first_name.ilike.%Jane Smith%,last_name.ilike.%Jane Smith%,email.ilike.%Jane Smith%
//
//    Nobody's `first_name` is "Jane Smith", so searching a member's actual full
//    name — the obvious thing to type — returned nothing. Splitting the query
//    into words and matching first/last across them fixes it.
//
// 2. THE QUERY WAS INTERPOLATED RAW into PostgREST's `or=` grammar, where `,`
//    `(` `)` and `.` are syntax. A search for "Smith, Jane" or "O'Brien (ret)"
//    did not just fail to match, it produced a malformed filter and a 400 —
//    surfacing a raw database error to the operator. Values are now sanitized
//    and the wildcard characters `%` and `_` are stripped so they cannot widen
//    a search into "everyone".
//
// Pure string building, no Supabase import, so it is unit-testable.

/** Most profiles a single search may return. */
export const SEARCH_LIMIT = 25;

/** Longest query we will build a filter from; anything more is truncated. */
const MAX_QUERY_LENGTH = 120;

/** At most this many words are used; extra words are ignored. */
const MAX_TERMS = 4;

/**
 * Strip everything that is PostgREST `or=` syntax or an ILIKE wildcard.
 *
 * Removed: `, ( ) . : " \` (filter grammar) and `% _ *` (wildcards). `*` matters
 * as much as `%`: PostgREST documents `*` as the wildcard for its `like`/`ilike`
 * operators ("use * in place of %") and expands it server-side, so a query of
 * `*` would otherwise reach Postgres as `ILIKE '%%%'` and match every member —
 * the exact widening this function exists to prevent. Whitespace is collapsed.
 * What survives is plain text safe to drop between two `%` in an `ilike`.
 */
export function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/[,().:"'\\%_*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split a query into the words to match on: sanitized, de-duplicated
 * case-insensitively, capped at MAX_TERMS.
 */
export function searchTerms(raw: string): string[] {
  const cleaned = sanitizeSearchTerm((raw ?? "").slice(0, MAX_QUERY_LENGTH));
  if (!cleaned) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of cleaned.split(" ")) {
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    terms.push(word);
    if (terms.length >= MAX_TERMS) break;
  }
  return terms;
}

/**
 * Build the PostgREST `or=` filter for a member search, or null when the query
 * has nothing usable left in it (caller should then not run a query at all —
 * an empty filter would match everyone).
 *
 * One word  → match it against first_name, last_name or email.
 * Two words → additionally match them as a FULL NAME, in either order, so both
 *             "Jane Smith" and "Smith Jane" find Jane Smith. The full-name
 *             clauses are `and(...)` groups, so a two-word query still returns
 *             the loose single-field matches too and never gets narrower than
 *             the old behaviour.
 * Three+    → every word is matched loosely, plus the first/last pair as a full
 *             name (middle names and suffixes are common and shouldn't block a
 *             hit).
 *
 * `extraColumns` adds further loosely-matched columns for tables that have them
 * (the legacy roster also matches `cert_number`). Column names are emitted as
 * given, so pass literals from the calling code — never user input.
 */
export function buildMemberSearchFilter(
  raw: string,
  options: { extraColumns?: string[] } = {},
): string | null {
  const terms = searchTerms(raw);
  if (terms.length === 0) return null;

  const columns = ["first_name", "last_name", "email", ...(options.extraColumns ?? [])];
  const clauses: string[] = [];
  for (const term of terms) {
    for (const column of columns) clauses.push(`${column}.ilike.%${term}%`);
  }

  if (terms.length >= 2) {
    const first = terms[0];
    const last = terms[terms.length - 1];
    clauses.push(`and(first_name.ilike.%${first}%,last_name.ilike.%${last}%)`);
    clauses.push(`and(first_name.ilike.%${last}%,last_name.ilike.%${first}%)`);
  }

  return clauses.join(",");
}

/** Full name for display, falling back to the email and then an em dash. */
export function memberDisplayName(row: {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
}): string {
  const full = [row.first_name, row.last_name].filter(Boolean).join(" ").trim();
  return full || row.email || "—";
}

/** Where a search result links to in the admin console. */
export function memberHref(id: string): string {
  return `/admin/members/${id}`;
}
