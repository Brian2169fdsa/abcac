// ABCAC — the member's own data export: what it says when it cannot be made.
//
// These live here rather than in src/app/api/account/export/route.ts because a
// Next.js route module may only export the handlers and a fixed set of config
// fields; anything else fails `next build` with "not a valid Route export
// field". The route imports them, and tests assert on them, so the sentence the
// member reads is written down in exactly one place.

/**
 * Shown when any section of the record could not be read. Plain English, no
 * database detail — the real reason goes to the server log via `logAndMask`.
 */
export const EXPORT_UNAVAILABLE_MESSAGE =
  "We could not read every part of your ABCAC record just now, so no data file was produced. "
  + "Nothing has been lost and nothing has changed. Try the download again in a moment, and "
  + "contact ABCAC if it keeps happening.";

/** Machine-readable reason on the refusal body. */
export const EXPORT_UNAVAILABLE_CODE = "export_incomplete";
