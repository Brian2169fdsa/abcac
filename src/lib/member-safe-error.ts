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

/**
 * The DIGITAL APPLICATION PACKET's read failure, and nothing else. "Nothing you
 * have saved has been lost. Do not start over." is about the packet a member is
 * part-way through typing; on a screen with no packet on it, it is a sentence
 * about something the member is not doing. Every other member read — lists,
 * forms, the dashboard — takes MEMBER_READ_ERROR below.
 */
export const MEMBER_LOAD_ERROR =
  "We could not load your saved packet just now. Refresh this page in a moment — nothing you have saved has been lost. Do not start over.";

/**
 * Shown when a member READ fails on a screen that is not the packet.
 *
 * MEMBER_LOAD_ERROR above is written for ONE object — the digital application
 * packet, where "nothing you have saved has been lost. Do not start over." is
 * both true and the only instruction that matters. It was the mask on twenty
 * other member pages as well, and on those it is a sentence about a different
 * thing: a member whose certification list failed to load was told their SAVED
 * PACKET could not be read and not to start over, on a page with no form to
 * start over on. A sentence about the wrong object reads as a glitch, and a
 * glitch is the one conclusion the member must NOT draw — the whole job of this
 * banner is "reload before you believe this screen".
 *
 * The shape is the house one: SUPERVISEE_LOAD_ERROR
 * (src/app/(portal)/account/experience/page.tsx), the REQUIREMENT_UNAVAILABLE_*
 * family (src/lib/ceu-compliance.ts) and THREAD_LOAD_ERROR_STAFF
 * (src/lib/application-threads-server.ts) all say the same three things — the
 * screen could not be read, this is NOT a claim about the record, and here is
 * the one next step. It says nothing a page cannot know, because it is printed
 * by twenty of them; each page adds its own sentence after it naming what is
 * missing and what not to do about it, and those sentences are where the
 * subject-specific detail lives.
 */
export const MEMBER_READ_ERROR =
  "We could not load this page just now, so it is showing less than everything. That is not a "
  + "statement about what ABCAC holds on your record — refresh this page in a moment, and contact "
  + "ABCAC if it keeps happening.";

/**
 * The member message centre (/account/messages) only.
 *
 * Every other non-packet surface prints a sentence of its own beside
 * MEMBER_READ_ERROR. This one has nowhere to put it: on a failed read the panel
 * replaces its whole list — "No messages yet." included — with this one banner,
 * so if the banner does not name the two false readings, nothing on the screen
 * does. Both are refused here by name, because they point the member in
 * opposite and equally wrong directions: "ABCAC never wrote back" (so stop
 * waiting) and "my message never arrived" (so send it again).
 */
export const MEMBER_MESSAGES_LOAD_ERROR =
  "We could not load your messages just now, so none are listed below. That is not a statement "
  + "that ABCAC has sent you none, and nothing you have sent has been lost — refresh this page in "
  + "a moment, and contact ABCAC if it keeps happening.";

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
