// ABCAC — "has the content engine been installed on this database yet?"
//
// The engine's tables arrive in migrations 070-072, which the owner applies by
// hand. Until that happens every query behind every content screen fails. A
// staff member looking at those screens should be told what to do about it, not
// shown a Postgres error string — so each surface routes its error through this
// and renders the setup notice instead.

/**
 * Postgres 42P01 / PostgREST PGRST205 — the table is not there at all.
 *
 * Deliberately narrow: `permission denied`, an RLS refusal, a statement
 * timeout and an expired JWT are all real failures that must keep surfacing as
 * errors rather than being disguised as "not set up yet".
 */
export function isMissingTable(message: string | undefined | null): boolean {
  return Boolean(
    message && /relation .* does not exist|could not find the table/i.test(message),
  );
}
