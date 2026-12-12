// ABCAC — "has the content engine been installed on this database yet?"
//
// The engine's tables (content_items, content_topics, abcac_facts, …) arrive in
// migrations 070-072, which the owner applies by hand. Until then every read
// behind /admin/content fails with "relation does not exist", and the console
// has two jobs:
//
//   1. Say so in plain words. A board member opening Content and reading
//      `relation "public.content_items" does not exist` has been handed a
//      stack trace, not an answer.
//   2. Never show the Postgres text for ANY failure. The detail belongs in the
//      server log (logAndMask), which is where staff and these tests can read
//      it; the screen gets one sentence.
//
// `isMissingTable` lived in the dashboard panel, which was the only screen that
// handled the case. It is here now so the four /admin/content pages share one
// definition rather than four different guesses at the wording.

/**
 * Postgres 42P01 / PostgREST PGRST205 — the engine's migrations have not been
 * applied here yet. Deliberately narrow: a permission error, an RLS refusal or
 * a missing COLUMN is a real failure that must still be reported, not quietly
 * relabelled as "not set up".
 */
export function isMissingTable(message: string | undefined): boolean {
  return Boolean(
    message && /relation .* does not exist|could not find the table/i.test(message),
  );
}

/** Headline for the not-installed-yet notice. */
export const CONTENT_NOT_SET_UP_TITLE = "Not set up on this database yet.";

/** Body for the not-installed-yet notice. Names the migrations, not a table. */
export const CONTENT_NOT_SET_UP_BODY =
  "The content engine's tables come from migrations 070-072. Once those are applied, this page fills in. Nothing is broken and nothing has been lost.";

/**
 * Staff-facing copy for a content read that failed for some OTHER reason. The
 * Postgres detail goes to the server log via logAndMask, never to the screen.
 */
export const CONTENT_LOAD_ERROR =
  "We could not load this just now. Reload the page in a moment — nothing has been lost. If it keeps failing, the detail is in the server log.";
