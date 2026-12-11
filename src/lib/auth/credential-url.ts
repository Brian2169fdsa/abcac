/**
 * Keeping credentials out of the address bar.
 *
 * The sign-in, sign-up and password forms are submitted by React. If one is
 * ever submitted as a plain GET (an old build, a browser with scripts blocked,
 * a click before the page finished loading) the browser puts every field in the
 * query string, where it lands in history, bookmarks and server logs. The forms
 * now declare method="post" and stay disabled until React is ready; this helper
 * cleans up a URL that already carries a password.
 */

/** Query-string names the auth forms use for a password field. */
export const CREDENTIAL_PARAMS = ["password", "pw", "pw2", "new_password", "confirm_password"] as const;

/** Other form fields a leaked GET submit carries along with the password. */
const COMPANION_PARAMS = ["email", "first", "last", "phone", "terms", "cert_status"] as const;

/**
 * Returns the query string (with its leading "?", or "" when nothing is left)
 * with credential fields removed, or null when the query string holds no
 * credential and should be left alone. When a password is present the other
 * fields of the same form are dropped too; unrelated parameters such as `next`
 * or `error` are kept.
 */
export function stripCredentialParams(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!CREDENTIAL_PARAMS.some((name) => params.has(name))) return null;
  for (const name of [...CREDENTIAL_PARAMS, ...COMPANION_PARAMS]) params.delete(name);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/**
 * Browser side: rewrites the current history entry without credential fields.
 * Call from an effect on mount. Returns true when the URL was changed.
 */
export function scrubCredentialsFromUrl(win: Pick<Window, "location" | "history"> | undefined = typeof window === "undefined" ? undefined : window): boolean {
  if (!win) return false;
  const cleaned = stripCredentialParams(win.location.search);
  if (cleaned === null) return false;
  win.history.replaceState(win.history.state, "", `${win.location.pathname}${cleaned}${win.location.hash}`);
  return true;
}
