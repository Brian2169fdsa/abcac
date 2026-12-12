// ABCAC — a console read that did not answer is never rendered as "this
// member has none of that".
//
// ── The one fact this module exists for ─────────────────────────────────────
// supabase-js RESOLVES a failed query. `const { data } = await
// sb.from("certifications").select("*")` throws NOTHING and discards the
// `error` completely — postgrest-js only throws under `throwOnError`, which
// this repo never sets — so an enclosing try/catch never sees it either. The
// three shapes that follow from that are the whole problem:
//
//   • a failed `select` returns `data: null`, NOT `[]`, so `data ?? []` turns
//     a refused read into an empty table and the page prints the empty-state
//     sentence it keeps for a member who genuinely has no records;
//   • a count query returns `count: null` WITH an `error`, so `count ?? 0`
//     turns a failed count into "none";
//   • `maybeSingle()` with zero rows sets `data = null, error = null`, which is
//     indistinguishable from a failure unless the error is bound.
//
// On /admin/members/[id] that produced a 360° member record in which "No
// certifications issued.", "No payments recorded.", "Nothing due — this member
// is all caught up." and a 0-hour CEU score were all printed over tables the
// page had not been able to read. Staff act on that screen: they issue
// credentials from it, they tell members what ABCAC holds for them, and they
// re-request documents that are already on file.
//
// ── The shape ───────────────────────────────────────────────────────────────
// Every read binds its error and comes back with `unreadable: string[]` — the
// surfaces whose read did not answer. It is ALWAYS present and `[]` when the
// read answered, never optional and never undefined, so a caller cannot
// overlook a missing key, and `[]` that is sometimes non-empty cannot be
// mistaken for data. A page merges its reads' arrays (`mergeUnreadable`) and
// then asks `unreadableNotice(unreadable, table)` per section: when a surface
// is unreadable the section REFUSES the claim that depends on it — a dash, or
// a sentence naming what could not be loaded — rather than printing a zero or
// an empty state.
//
// Raw Postgres text never reaches a human: the real reason goes to the server
// log through `logAndMask` (console.error) and the screen gets a plain
// sentence. This is a STAFF surface, so the sentence may say more than the
// member copy does — which table, and what not to conclude from it — but it
// still carries no constraint name, no SQL and no PostgREST code.
//
// Same convention as `adminReadError` in lib/admin-list-window.ts (one read,
// one sentence) and as `unreadable` in lib/assistant/member-tools.ts (many
// reads, one machine-readable list). This module is the second of those, for a
// page assembled out of twenty reads.

import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";

/** A list read, with whether it answered. */
export interface TableRead<T> {
  /**
   * The rows the read returned. `[]` when the read did NOT answer — which is
   * why it must never be read as "there are none" without consulting
   * `unreadable` first.
   */
  rows: T[];
  /**
   * The surfaces whose read did not answer: `[]` or `[key]`. Always present.
   */
  unreadable: string[];
  /** True exactly when `unreadable` is non-empty. Convenience for one read. */
  readFailed: boolean;
}

/** A single-row read (`maybeSingle`), with whether it answered. */
export interface RowRead<T> {
  /**
   * The row, or null. Null means "no such row" ONLY when `readFailed` is
   * false: `maybeSingle()` answers `data: null, error: null` for zero rows and
   * `data: null, error` for a failure, and those are the two states this type
   * exists to keep apart.
   */
  row: T | null;
  /** The surfaces whose read did not answer: `[]` or `[key]`. Always present. */
  unreadable: string[];
  /** True exactly when `unreadable` is non-empty. */
  readFailed: boolean;
}

/**
 * A read's key: normally the table name, so the log line and the staff
 * sentence both name the thing that failed.
 *
 * Two reads of ONE table in different directions get distinct keys — see
 * `supervision_records` and `supervision_records:supervisee` in SURFACE_LABELS
 * — because the two sections they feed have to be able to refuse
 * independently. A key is a label lookup, not a SQL identifier.
 */
export type SurfaceKey = string;

const ok = <T,>(rows: T[]): TableRead<T> => ({ rows, unreadable: [], readFailed: false });
const failed = <T,>(key: SurfaceKey): TableRead<T> => ({
  rows: [],
  unreadable: [key],
  readFailed: true,
});

/**
 * Run a list read and keep the one bit a bare destructure throws away:
 * WHETHER it answered.
 *
 * `data ?? []` is correct only on the success branch, and it is deliberately
 * NOT applied to the failure branch: a failed select answers `data: null`, and
 * coalescing that to `[]` is exactly the swallow this module exists to stop.
 * The catch is kept for a genuine transport throw, and cannot be the only
 * guard, because a query error does not throw at all.
 */
export async function safeListWithStatus<T = unknown>(
  query: PromiseLike<{ data: unknown; error: unknown }>,
  key: SurfaceKey,
  context: string,
): Promise<TableRead<T>> {
  try {
    const { data, error } = await query;
    if (error) {
      logAndMask(`${context}:${key}`, error, ADMIN_LOAD_ERROR);
      return failed<T>(key);
    }
    return ok<T>((data ?? []) as T[]);
  } catch (err) {
    logAndMask(`${context}:${key}`, err, ADMIN_LOAD_ERROR);
    return failed<T>(key);
  }
}

/**
 * Run a `maybeSingle()` read and keep whether it answered.
 *
 * The caller cannot infer it: zero rows and a failed read both arrive as
 * `data: null`, and only the bound `error` tells them apart. A page that
 * treats both as "no row" turns a failed profile read into a 404 and a failed
 * preferences read into "opted out of everything".
 */
export async function safeRowWithStatus<T = unknown>(
  query: PromiseLike<{ data: unknown; error: unknown }>,
  key: SurfaceKey,
  context: string,
): Promise<RowRead<T>> {
  try {
    const { data, error } = await query;
    if (error) {
      logAndMask(`${context}:${key}`, error, ADMIN_LOAD_ERROR);
      return { row: null, unreadable: [key], readFailed: true };
    }
    return { row: (data ?? null) as T | null, unreadable: [], readFailed: false };
  } catch (err) {
    logAndMask(`${context}:${key}`, err, ADMIN_LOAD_ERROR);
    return { row: null, unreadable: [key], readFailed: true };
  }
}

/**
 * Every surface that did not answer, across a page's reads, in the order the
 * reads were declared and without repeats.
 *
 * Takes the read results themselves rather than booleans: a page with twenty
 * reads cannot keep twenty flags straight, and a flag that is read in one
 * place and forgotten in another is how `readFailed` came to be destructured
 * away at a call site that needed it (lib/assistant/member-tools.ts).
 */
export function mergeUnreadable(...reads: Array<{ unreadable: string[] }>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const read of reads) {
    for (const key of read.unreadable) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/**
 * What staff call each surface. Table names are for the log line; this is for
 * the screen.
 */
export const SURFACE_LABELS: Readonly<Record<string, string>> = {
  profiles: "this member's profile",
  "profiles:viewer": "your own access level",
  employment_records: "employment history",
  certifications: "certifications",
  other_certifications: "other certifications",
  ceu_records: "CEU records",
  documents: "documents",
  document_requests: "document requests",
  applications: "applications",
  payments: "payments",
  supervision_records: "supervision given (as supervisor)",
  "supervision_records:supervisee": "supervision received (as supervisee)",
  supervision_authorizations: "supervision authorizations",
  name_change_requests: "name change requests",
  verification_requests: "verification requests",
  reciprocity_requests: "reciprocity requests",
  messages: "messages",
  invoices: "invoices",
  payments_and_invoices: "invoices and payments",
  cert_schedules: "the renewal requirement",
  member_tasks: "tasks",
  notification_preferences: "notification preferences",
  activity: "part of the activity history",
};

/** The staff label for a surface key, falling back to the key itself. */
export function surfaceLabel(key: SurfaceKey): string {
  return SURFACE_LABELS[key] ?? key;
}

/** "a, b and c" — so a sentence naming three surfaces reads as one. */
function joinLabels(keys: SurfaceKey[]): string {
  const labels = keys.map(surfaceLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/**
 * The sentence that goes where an empty state would have gone.
 *
 * It says three things, because staff act on this screen: what could not be
 * read, that nothing here is evidence the member has no such records, and that
 * the reason is in the server log rather than on the screen. The second clause
 * is the load-bearing one — the whole defect is a reader concluding "none"
 * from a blank.
 */
export function unreadableSentence(keys: SurfaceKey[]): string {
  return (
    `${joinLabels(keys)} could not be read just now, so nothing is listed here. ` +
    "That is not a statement that this member has none — reload before acting on this, " +
    "and do not tell the member their record is empty on the strength of it. " +
    "The detail is in the server log."
  );
}

/**
 * The per-section refusal, or null when every surface the section needs
 * answered.
 *
 * `null` is the "say the ordinary thing" signal, so a genuinely empty table
 * keeps its ordinary empty state. Refusing to make a true statement is as much
 * a bug as making a false one.
 */
export function unreadableNotice(
  unreadable: string[],
  needs: SurfaceKey | SurfaceKey[],
): string | null {
  const wanted = Array.isArray(needs) ? needs : [needs];
  const missing = wanted.filter((key) => unreadable.includes(key));
  return missing.length === 0 ? null : unreadableSentence(missing);
}

/**
 * The text for a table's `empty` slot: the ordinary empty-state copy when the
 * read answered, the refusal when it did not.
 */
export function emptyStateText(
  unreadable: string[],
  needs: SurfaceKey | SurfaceKey[],
  empty: string,
): string {
  return unreadableNotice(unreadable, needs) ?? empty;
}

/**
 * The page-level banner naming everything that did not answer, or null when
 * everything did.
 *
 * A per-section sentence tells a reader looking AT that section. This one
 * tells a reader who opened the page to answer a question and may never
 * scroll to the section that failed.
 */
export function unreadableBanner(unreadable: string[]): string | null {
  if (unreadable.length === 0) return null;
  return (
    `Part of this page could not be read: ${joinLabels(unreadable)}. ` +
    "Those sections are showing nothing rather than everything, and nothing on this page " +
    "is evidence that this member has no such records. Reload before acting on it. " +
    "The detail is in the server log."
  );
}

/**
 * The CEU card's refusal when the member's own HOURS could not be read.
 *
 * Distinct from REQUIREMENT_UNAVAILABLE_STAFF_NOTE in lib/ceu-compliance,
 * which is about the denominator: a readable 0 hours against a published 40 is
 * a finding staff act on, and an unreadable `ceu_records` presented as 0 is a
 * fabricated one. Staff-voiced, because the member's own copy
 * (CEU_HOURS_UNAVAILABLE_NOTE) is addressed to "you".
 */
export const ADMIN_CEU_HOURS_UNREADABLE_NOTE =
  "This member's CEU records could not be read just now, so no hours are reported above. " +
  "That is not a statement that they have logged none — do not score their renewal, " +
  "and do not ask them to re-submit certificates, on the strength of this screen. " +
  "Reload in a moment. The detail is in the server log.";
