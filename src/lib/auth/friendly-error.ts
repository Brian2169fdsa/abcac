/**
 * Turns an auth failure into text a member can act on.
 *
 * When the sign-in service cannot be reached, the browser's fetch rejects with
 * a TypeError whose message is engine-specific ("Failed to fetch" in Chrome,
 * "NetworkError when attempting to fetch resource." in Firefox, "Load failed"
 * in Safari). supabase-js usually returns that as an error object rather than
 * throwing, so the raw text used to reach the page. Everything else — invalid
 * credentials, email not confirmed, rate limits — keeps its own message.
 */
export const AUTH_UNREACHABLE_MESSAGE =
  "We couldn't reach the sign-in service. Check your connection and try again.";

export const AUTH_GENERIC_MESSAGE = "Something went wrong. Please try again.";

const NETWORK_PATTERN = /failed to fetch|networkerror|load failed|network request failed|fetch failed/i;

export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (typeof error === "string") return NETWORK_PATTERN.test(error);
  if (error && typeof error === "object") {
    const { name, message } = error as { name?: unknown; message?: unknown };
    if (name === "TypeError" || name === "AuthRetryableFetchError") return true;
    if (typeof message === "string" && NETWORK_PATTERN.test(message)) return true;
  }
  return false;
}

/**
 * Message to show for an error returned by (or thrown from) a Supabase auth
 * call. A returned error keeps its own message unless it is a network failure;
 * anything without a usable message falls back to the generic line.
 */
export function friendlyAuthError(error: unknown): string {
  if (isNetworkFailure(error)) return AUTH_UNREACHABLE_MESSAGE;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return AUTH_GENERIC_MESSAGE;
}
