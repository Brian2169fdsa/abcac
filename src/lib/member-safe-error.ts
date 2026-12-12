// Members must never read raw Postgres / Supabase text. A banner like
//
//   new row for relation "applications" violates check constraint
//   "applications_app_type_check"
//
// tells an applicant nothing, names our tables back at them, and reads as a
// crash. Every member-facing branch that holds a database error therefore runs
// it through logAndMask(): the real detail goes to the server log (Vercel
// function logs for a server action, the browser console for a client upload)
// so staff and this repo's tests can still see exactly what Postgres rejected,
// and the member gets one plain sentence.

/** Shown when a member write fails. Never includes the database detail. */
export const MEMBER_SAVE_ERROR =
  "We could not save your work just now. Your entries are still on this page — please try again, and contact ABCAC if it keeps happening.";

/** Shown when a member read fails, so a blank screen is never mistaken for lost work. */
export const MEMBER_LOAD_ERROR =
  "We could not load your saved packet just now. Refresh this page in a moment — nothing you have saved has been lost. Do not start over.";

/** Flatten a Supabase/Postgres error (or anything else thrown) into one log line. */
export function describeError(detail: unknown): string {
  if (detail === null || detail === undefined) return "unknown error";
  if (typeof detail === "string") return detail;
  if (detail instanceof Error) return `${detail.name}: ${detail.message}`;
  const error = detail as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
  const parts = [
    error.code ? `code=${String(error.code)}` : null,
    error.message ? String(error.message) : null,
    error.details ? `details=${String(error.details)}` : null,
    error.hint ? `hint=${String(error.hint)}` : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" | ");
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

/**
 * Log the real failure under `context` and return the plain sentence to show
 * the member. The return value is deliberately the member copy, so a call site
 * can do `return { ok: false, error: logAndMask(...) }` and cannot accidentally
 * leak the detail it just logged.
 */
export function logAndMask(context: string, detail: unknown, memberMessage: string = MEMBER_SAVE_ERROR): string {
  console.error(`[${context}] ${describeError(detail)}`);
  return memberMessage;
}
