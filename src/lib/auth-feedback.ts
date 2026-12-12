// ABCAC — what a member is TOLD on the sign-up / sign-in / email-link path.
//
// Every branch of /signup, /login, /forgot and /auth/callback that holds a
// Supabase auth failure reads its copy from here, for two reasons:
//
//  1. CLAUDE.md: members never see raw database or provider text. Supabase
//     returns strings like "User already registered", "Invalid login
//     credentials" and "Database error saving new user" — the first is wrong
//     advice for ABCAC (see below), the last names our database back at the
//     member. The real text is logged with logAndMask(); these sentences are
//     what the member reads.
//
//  2. THE 312 PRE-CREATED ACCOUNTS. scripts/invite-legacy-members.ts
//     --create-only made an auth.users row for every person on the legacy
//     roster — real address, no password, never told. When one of them signs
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
}

export const SIGNUP_GENERIC_ERROR =
  "We could not create your account just now. Please try again, and contact ABCAC if it keeps happening.";

export const SIGNIN_GENERIC_ERROR =
  "We could not sign you in just now. Please try again, and contact ABCAC if it keeps happening.";

/** The "you already have an account" panel on /signup. */
export const ACCOUNT_EXISTS_HEADLINE = "You already have an ABCAC account";
export const ACCOUNT_EXISTS_DETAIL =
  "ABCAC already has an account for that email address — accounts were created for everyone on the certification roster, so most members already have one even if they have never signed in. Do not create a second account: set a password with the link below and then sign in.";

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
} as const;

export type AuthLinkReason = keyof typeof AUTH_LINK_REASONS;

/** The sentence for a `?error=` reason, or null for anything unrecognized. */
export function authLinkMessage(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return (AUTH_LINK_REASONS as Record<string, string>)[reason] ?? null;
}
