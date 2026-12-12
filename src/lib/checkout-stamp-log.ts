// ABCAC — making a failed Checkout-session stamp visible to whoever reads the
// server logs.
//
// Stamping the Checkout session id onto the workflow record it pays for is
// deliberately BEST EFFORT: a member must be able to pay even when the stamp
// cannot be written, and the webhook re-writes the same value when it marks
// the record paid. That part is a correct decision and this module does not
// change it.
//
// What was wrong is that "best effort" had been written as a `try/catch`
// around `await admin.from(...).update(...)`. supabase-js RESOLVES a failed
// query rather than throwing, so the catch never ran, the discarded
// `{ error }` was the only record that anything had gone wrong, and a failing
// stamp produced NO LOG LINE AT ALL.
//
// That silence matters more here than almost anywhere else in the portal.
// Migration 068 is what adds `stripe_session_id` to `applications` and
// `invoices` — the two record types that take the most money. Until it is
// applied, every stamp on those two tables fails with `column
// "stripe_session_id" ... does not exist`, and the owner's single biggest
// manual task (matching a payment to the paperwork it belongs to) silently
// keeps no link, with nothing anywhere to say so.
//
// So: still best effort, still never thrown, still never shown to a member.
// But logged, with the table, the record and the Postgres text, so the cause
// is visible rather than inferred.
//
// The message builder is pure so it can be tested without Stripe or Supabase;
// only `reportStampFailure` touches the console.

/** The stamp that was attempted, as the operator needs to see it. */
export interface StampAttempt {
  /** Table the session id was being written to. */
  table: string;
  /** Primary key of the record. */
  recordId: string;
  /** The Stripe Checkout session id being stamped. */
  sessionId: string;
}

/**
 * The shape of a supabase-js query error, reduced to what is worth logging.
 * Not imported from supabase-js: a genuine thrown value may have none of it.
 */
export interface StampErrorLike {
  message?: unknown;
  code?: unknown;
  details?: unknown;
}

/**
 * Postgres `undefined_column`. This is the code a stamp returns when the
 * column the migration adds is not there yet, which is the one cause an
 * operator can fix directly — so it is the one cause this module names.
 */
export const UNDEFINED_COLUMN_CODE = "42703";

/**
 * Said only on `42703`. Every other failure gets the Postgres text and no
 * guess: a stamp can fail for reasons that have nothing to do with a
 * migration, and pointing at the wrong fix is worse than pointing at none.
 */
export const MISSING_COLUMN_HINT =
  "The column this stamp writes is not in the database. "
  + "Migration 068 (supabase/migrations/068_checkout_session_linkage.sql) is "
  + "what adds stripe_session_id to applications and invoices; until it is "
  + "applied no payment on those records keeps a Stripe reference.";

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

/** Pull the loggable fields off either a query error or a thrown value. */
function describe(cause: unknown): { code: string; message: string; details: string } {
  if (cause instanceof Error) {
    return { code: "", message: cause.message, details: "" };
  }
  if (cause && typeof cause === "object") {
    const like = cause as StampErrorLike;
    return { code: text(like.code), message: text(like.message), details: text(like.details) };
  }
  return { code: "", message: text(cause), details: "" };
}

/**
 * The operator-facing line for one failed stamp. Pure.
 *
 * Carries no member data: a record id and a Stripe session id are references,
 * not a name, an email or an amount.
 */
export function stampFailureMessage(attempt: StampAttempt, cause: unknown): string {
  const { code, message, details } = describe(cause);
  const parts = [
    `checkout session stamp failed on ${attempt.table}`,
    `record=${attempt.recordId || "(none)"}`,
    `session=${attempt.sessionId || "(none)"}`,
  ];
  if (code) parts.push(`code=${code}`);
  parts.push(`error=${message || "(no message)"}`);
  if (details) parts.push(`details=${details}`);
  // The member paid regardless — say so, so nobody reads this as a failed
  // payment and starts refunding things.
  parts.push("The member's payment was unaffected; only the record's Stripe reference is missing.");
  if (code === UNDEFINED_COLUMN_CODE) parts.push(MISSING_COLUMN_HINT);
  return parts.join(" | ");
}

/**
 * Log one failed stamp. Never throws: a diagnostic that can break the payment
 * path it is diagnosing is worse than no diagnostic.
 */
export function reportStampFailure(attempt: StampAttempt, cause: unknown): void {
  try {
    console.error(stampFailureMessage(attempt, cause));
  } catch {
    // Nothing left to do. The caller is mid-checkout.
  }
}
