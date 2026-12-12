// ABCAC — what a member is TOLD on the sign-up / sign-in / email-link path.
//
// Every branch of /signup, /login, /forgot, /reset-password and /auth/callback
// that holds a Supabase auth failure reads its copy from here, for two reasons:
//
//  1. CLAUDE.md: members never see raw database or provider text. Supabase
//     returns strings like "User already registered", "Invalid login
//     credentials" and "Database error saving new user" — the first is wrong
//     advice for ABCAC (see below), the last names our database back at the
//     member. The real text is logged with logAndMask(); these sentences are
//     what the member reads.
//
//  2. THE PRE-CREATED ROSTER ACCOUNTS. scripts/invite-legacy-members.ts
//     --create-only made an auth.users row for every person on the legacy
//     roster who had an email — real address, no password, email_confirm:true,
//     and never told the account exists. (docs/MEMBER-DATA-REPORT.md records
//     283 created on 2026-07-20; more may have been added as addresses were
//     found. Nothing here depends on the exact count.) When one of them signs
//     up, Supabase will NOT create a second account:
//       • with "Confirm email" ON  — signUp returns no error at all and an
//         obfuscated user whose `identities` array is EMPTY, and sends no mail.
//         Read naively that looks like success, so the member is told to check
//         an inbox nothing will ever arrive in.
//       • with "Confirm email" OFF — signUp errors with "User already
//         registered".
//     Both are the same fact and both have the same fix: set a password with
//     "Forgot password". classifySignUp() below detects either shape so the
//     member is sent there instead of into a dead end.
//
// Pure functions, no React and no Supabase imports — so the decisions are
// unit-tested in tests/signup-flow.test.ts.

/** Shape of a Supabase auth error, kept local so this module stays dependency-free. */
export interface AuthErrorLike {
  message?: string | null;
  code?: string | null;
  status?: number | null;
  /**
   * supabase-js names some failures only here — notably
   * AuthSessionMissingError, which is how getUser()/updateUser() report "there
   * is no session" (status 400, message "Auth session missing!"). Telling that
   * apart from a transport failure is the whole job of
   * recoverySessionState().
   */
  name?: string | null;
}

export const SIGNUP_GENERIC_ERROR =
  "We could not create your account just now. Please try again, and contact ABCAC if it keeps happening.";

export const SIGNIN_GENERIC_ERROR =
  "We could not sign you in just now. Please try again, and contact ABCAC if it keeps happening.";

export const RESET_GENERIC_ERROR =
  "We could not set your new password just now. Please try again, and contact ABCAC if it keeps happening.";

// ---------------------------------------------------------------------------
// WHAT /signup SHOWS AFTER A SUBMIT, AND WHY IT IS WRITTEN AS "IF"
//
// /signup renders ONE screen for two different outcomes: "a confirmation email
// is on its way" and "that address already has an account". It must, because
// showing a different screen for the second is an email-enumeration oracle: a
// stranger could type any address and read back whether that person holds an
// ABCAC credential. On a certification body's member list that is a real harm,
// and it is exactly what Supabase itself tries to prevent by answering a
// duplicate signup with an obfuscated success (see classifySignUp below).
//
// So the copy below names both possibilities as possibilities and never
// confirms either one for the address that was typed. Both blocks are always
// shown, in both outcomes, and the page offers both actions (open the email /
// set a password). The classification is still made — it is just not
// rendered, logged or hinted at client-side.
//
// Do not "improve" this by hiding one block, changing the heading per outcome,
// or logging which branch was taken in the browser: any of those turns this
// page back into the oracle.
// ---------------------------------------------------------------------------

/** Heading of the single post-submit screen. */
export const SIGNUP_PENDING_HEADLINE = "Check your email";

/** The "this address is new" half. Conditional on purpose — see above. */
export const SIGNUP_PENDING_NEW_DETAIL =
  "If that address is new to ABCAC, a confirmation link is on its way to it. Open the link on this device to activate your account, then finish your registration. Nothing arrives in a few minutes? Check your spam folder.";

/** The "ABCAC may already hold a record" half. Conditional on purpose. */
export const ACCOUNT_EXISTS_DETAIL =
  "If ABCAC already holds a record for that address, then no new account was created and no email was sent. Accounts were pre-created for everyone on the certification roster, so most members already have one even if they have never signed in. Do not create a second account: set a password instead, then sign in.";

/**
 * Shown on /login under the form, to EVERYONE and regardless of what happened,
 * for the same reason: the pre-created roster accounts have no password, so
 * their owners’ first sign-in attempt fails and "wrong password" is unhelpful
 * advice. Saying it unconditionally tells those members what to do without
 * revealing anything about any particular address.
 */
export const LOGIN_NO_PASSWORD_HINT =
  "Never set a password? Accounts already exist for everyone on the ABCAC certification roster. If you have held a credential, set a password instead of creating a second account.";

/** Fixed member-safe copy per Supabase failure, in match order. */
const ERROR_RULES: { test: RegExp; message: string }[] = [
  {
    test: /invalid[_ ]credentials|invalid login credentials|invalid email or password/i,
    message:
      "The email or password you entered is not correct. Check them and try again, or use “Forgot password” to set a new one.",
  },
  {
    test: /email[_ ]not[_ ]confirmed/i,
    message:
      "Your email address has not been confirmed yet. Open the confirmation link ABCAC emailed you, then sign in. If you no longer have it, use “Forgot password” to set a password instead.",
  },
  {
    test: /weak[_ ]password|password should be at least|password.*at least \d+ characters/i,
    message:
      "That password was rejected as too weak. Please use at least 8 characters, mixing letters and numbers.",
  },
  {
    test: /over[_ ](email[_ ]send[_ ])?rate[_ ]limit|over[_ ]request[_ ]rate[_ ]limit|rate limit|too many requests|for security purposes/i,
    message: "Too many attempts from this device just now. Please wait a minute and try again.",
  },
  {
    test: /signup[_ ]disabled|signups not allowed|email[_ ]provider[_ ]disabled/i,
    message:
      "New account sign-ups are turned off at the moment. Please contact ABCAC and staff will set your account up for you.",
  },
  {
    // updateUser() rejects reusing the current password. Say which password it
    // means, or the member retypes the same one and gets the same refusal.
    test: /same[_ ]password|should be different from the old password|different from the old/i,
    message: "That is already the password on this account. Please choose a different one.",
  },
  {
    // AuthSessionMissingError / an expired recovery token on /reset-password.
    // The member is not signed in any more, so there is nothing to update.
    test: /auth session missing|session[_ ]missing|session[_ ]not[_ ]found|refresh[_ ]token[_ ]not[_ ]found|bad[_ ]jwt|jwt expired/i,
    message:
      "Your password-reset link is no longer active. Request a fresh one from “Forgot password” and open it on this device.",
  },
  {
    test: /invalid[_ ]email|unable to validate email|email_address_invalid|validation[_ ]failed/i,
    message: "That email address does not look right. Please check it and try again.",
  },
  {
    // "Database error saving new user" / unexpected_failure: the signup could not
    // be completed server-side. Never repeat it — say what to do instead.
    test: /database error|unexpected[_ ]failure|duplicate key|violates|constraint|relation ".*"|internal server error/i,
    message:
      "We could not finish creating your account. ABCAC may already hold a record under that email address — try “Forgot password”, or contact ABCAC and staff will sort it out with you.",
  },
];

/** True when Supabase is telling us the email already has an account. */
export function isExistingAccountError(error: AuthErrorLike | null | undefined): boolean {
  if (!error) return false;
  const text = `${error.code ?? ""} ${error.message ?? ""}`;
  return /user[_ ]already[_ ]exists|email[_ ]exists|already registered|already been registered|user already exists/i.test(
    text,
  );
}

/**
 * The one plain sentence to show for a Supabase auth failure. Returns only
 * copy written here — the provider's own text is never passed through, so a
 * caller cannot leak it by forwarding the return value.
 */
export function authErrorMessage(
  error: AuthErrorLike | null | undefined,
  fallback: string = SIGNIN_GENERIC_ERROR,
): string {
  if (!error) return fallback;
  const text = `${error.code ?? ""} ${error.message ?? ""}`;
  for (const rule of ERROR_RULES) {
    if (rule.test.test(text)) return rule.message;
  }
  return fallback;
}

/**
 * What /signup should do with a signUp() result.
 *
 * - `signed_in`     — Supabase returned a session ("Confirm email" is OFF in the
 *                     Supabase dashboard). The member is already in; send them
 *                     to the portal rather than to an inbox.
 * - `confirm_email` — a confirmation link was sent; show "check your email".
 * - `account_exists`— the address already has an account (either shape above).
 * - `error`         — show `message`, and log the real failure.
 */
export type SignUpOutcome =
  | { kind: "signed_in" }
  | { kind: "confirm_email" }
  | { kind: "account_exists" }
  | { kind: "error"; message: string };

export interface SignUpResultLike {
  error?: AuthErrorLike | null;
  /** `data.user` from supabase.auth.signUp(). */
  user?: { identities?: unknown[] | null } | null;
  /** `data.session` from supabase.auth.signUp(). */
  session?: unknown | null;
}

export function classifySignUp(result: SignUpResultLike): SignUpOutcome {
  const { error, user, session } = result;
  if (error) {
    if (isExistingAccountError(error)) return { kind: "account_exists" };
    return { kind: "error", message: authErrorMessage(error, SIGNUP_GENERIC_ERROR) };
  }
  if (session) return { kind: "signed_in" };
  if (user) {
    // Supabase's anti-enumeration response for an address that already has a
    // CONFIRMED account: a user object with no identities, and no email sent.
    if (Array.isArray(user.identities) && user.identities.length === 0) {
      return { kind: "account_exists" };
    }
    return { kind: "confirm_email" };
  }
  // No error, no user, no session: nothing was created and no mail is coming.
  // Never promise an email that will not arrive.
  return { kind: "error", message: SIGNUP_GENERIC_ERROR };
}

/**
 * Why /auth/callback sent the member to /login or /forgot. The route puts one
 * of these in `?error=`; the page turns it back into a sentence. Shared so the
 * two sides cannot drift into a reason no page explains.
 */
export const AUTH_LINK_REASONS = {
  link_invalid:
    "That sign-in link is invalid, has already been used, or was opened in a different browser than the one you signed up in. Sign in below, or use “Forgot password” to set a password.",
  link_expired:
    "That email link has expired. Links are good for a short time only — sign in below, or use “Forgot password” to get a fresh one.",
  auth: "We couldn’t complete that sign-in link. Please sign in with your email and password.",
  reset_link_invalid:
    "That reset link is no longer valid. Request a fresh one below and open it on this device.",
  // /auth/callback was opened with no code and no token_hash at all — a
  // truncated link, a mail client that rewrote the URL, or a bare visit. It
  // used to redirect to `next` anyway, which meant a gated page with no
  // session and a bounce the member was never given a reason for.
  link_incomplete:
    "That email link arrived incomplete, so we could not sign you in. Open the link straight from the email rather than retyping it, or sign in below.",
} as const;

export type AuthLinkReason = keyof typeof AUTH_LINK_REASONS;

/** The sentence for a `?error=` reason, or null for anything unrecognized. */
export function authLinkMessage(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return (AUTH_LINK_REASONS as Record<string, string>)[reason] ?? null;
}

/** Where /auth/callback sends a member whose link verified successfully. */
export const RESET_PASSWORD_PATH = "/reset-password";

/**
 * Link types whose owner has no usable password: `recovery` asked to reset one,
 * `invite` has never had one (scripts/invite-legacy-members.ts invite mode).
 * Both must end up on the password form, and if the link will not verify both
 * belong on /forgot — /login is no use to someone with no password.
 *
 * `signup` and `email` confirmations are NOT in here: those members chose a
 * password on the way in, and sending them to a reset form would be nonsense.
 */
export function linkNeedsPassword(type: string | null | undefined): boolean {
  return type === "recovery" || type === "invite";
}

/**
 * The destination for a link that verified.
 *
 * A recovery link MUST land on the password form. Supabase’s own recovery
 * template is edited in the dashboard, and if it points at /auth/callback
 * without our `?next=`, `next` falls back to /account — so the member was
 * signed in by the link and dropped on their dashboard, never asked to set a
 * password. For one of the pre-created roster accounts that is a trap: they
 * have no password, so once that session expires they are locked out again
 * having been told nothing.
 */
export function verifiedLinkDestination(opts: { isRecovery: boolean; next: string }): string {
  if (opts.isRecovery && !opts.next.startsWith(RESET_PASSWORD_PATH)) return RESET_PASSWORD_PATH;
  return opts.next;
}

/**
 * What /reset-password may conclude from `supabase.auth.getUser()`.
 *
 * - `ready`         — the recovery session is in the browser; show the form.
 * - `link_unusable` — there is no session: the link was expired, already used,
 *                     or opened in a different browser. Send them to /forgot.
 * - `check_failed`  — we could not find out. NOT the same thing: saying "this
 *                     link is invalid" to someone whose link is fine (the
 *                     request merely failed) sends them round the reset loop
 *                     for ever. Ask them to retry instead.
 */
export type RecoverySessionState = "ready" | "link_unusable" | "check_failed";

/** Errors that mean "not signed in", as opposed to "we could not ask". */
const NO_SESSION_ERROR =
  /AuthSessionMissingError|auth session missing|session[_ ]missing|session[_ ]not[_ ]found|refresh[_ ]token[_ ]not[_ ]found|bad[_ ]jwt|jwt expired|user[_ ]not[_ ]found/i;

export function recoverySessionState(result: {
  user?: unknown | null;
  error?: AuthErrorLike | null;
}): RecoverySessionState {
  if (result.user) return "ready";
  const error = result.error;
  // supabase-js reports "there is no session" as an ERROR, not as a clean null
  // user, so an unbound `error` and a bound one both have to end up here.
  if (!error) return "link_unusable";
  if (NO_SESSION_ERROR.test(`${error.name ?? ""} ${error.code ?? ""} ${error.message ?? ""}`)) {
    return "link_unusable";
  }
  if (error.status === 401 || error.status === 403) return "link_unusable";
  return "check_failed";
}

export const RECOVERY_LINK_UNUSABLE =
  "This password-reset link is not active. Links expire after a short time, can only be used once, and must be opened in the same browser that asked for them.";

export const RECOVERY_CHECK_FAILED =
  "We could not check your reset link just now — that is a problem at our end, not with your link. Refresh this page in a moment. If it keeps happening, request a fresh link or contact ABCAC.";
