import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  ACCOUNT_EXISTS_DETAIL,
  AUTH_LINK_REASONS,
  LOGIN_NO_PASSWORD_HINT,
  RECOVERY_CHECK_FAILED,
  RECOVERY_LINK_UNUSABLE,
  RESET_GENERIC_ERROR,
  SIGNUP_PENDING_HEADLINE,
  SIGNUP_PENDING_NEW_DETAIL,
  authErrorMessage,
  authLinkMessage,
  linkNeedsPassword,
  recoverySessionState,
  verifiedLinkDestination,
} from "@/lib/auth-feedback";

// ---------------------------------------------------------------------------
// ACCOUNT ENTRY — the five surfaces a person touches before they have a login:
// /signup, /login, /forgot, /reset-password and /auth/callback.
//
// tests/signup-flow.test.ts already pins the duplicate-email classification and
// the callback's redirect targets. This file covers what that pass left:
//
//   • /reset-password showed the provider's own error text and read getUser()
//     without binding its error, so "we could not reach Supabase" and "your
//     link is dead" were rendered as the same (second) sentence.
//   • /auth/callback redirected a link carrying NO code and NO token_hash
//     straight to a gated page, and sent a verified recovery/invite link to
//     /account instead of the password form.
//   • /signup answered "that address already has an account" on its own
//     screen — an email-enumeration oracle over the ABCAC member list.
//
// Node environment, no DOM: the decisions live in src/lib/auth-feedback.ts and
// are tested as functions; the pages are checked for the wiring that puts those
// decisions on screen.
// ---------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, "..");
const source = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

const SIGNUP = source("src/app/signup/page.tsx");
const LOGIN = source("src/app/login/page.tsx");
const FORGOT = source("src/app/forgot/page.tsx");
const RESET = source("src/app/reset-password/page.tsx");
const CALLBACK = source("src/app/auth/callback/route.ts");

const SURFACES: [string, string][] = [
  ["/signup", SIGNUP],
  ["/login", LOGIN],
  ["/forgot", FORGOT],
  ["/reset-password", RESET],
];

describe("/reset-password — a failed read is not the same as a dead link", () => {
  // supabase.auth.getUser() RESOLVES in both cases and reports "no session" as
  // an error (AuthSessionMissingError, status 400), so the error has to be
  // bound AND read to tell them apart.

  it("shows the form when the recovery session is there", () => {
    expect(recoverySessionState({ user: { id: "u1" }, error: null })).toBe("ready");
  });

  it("reads supabase's AuthSessionMissingError as a link that cannot be used", () => {
    // The real shape: name set, status 400, user null, error non-null.
    expect(
      recoverySessionState({
        user: null,
        error: { name: "AuthSessionMissingError", message: "Auth session missing!", status: 400 },
      }),
    ).toBe("link_unusable");
    // An older client that returns a clean null instead must land in the same place.
    expect(recoverySessionState({ user: null, error: null })).toBe("link_unusable");
    // So must a 401/403 from the user endpoint.
    expect(recoverySessionState({ user: null, error: { message: "unauthorized", status: 401 } })).toBe("link_unusable");
    expect(recoverySessionState({ user: null, error: { code: "session_not_found" } })).toBe("link_unusable");
  });

  it("does NOT call a transport failure a dead link", () => {
    // AuthRetryableFetchError: the member's link may be perfectly good. Telling
    // them it expired sends them to /forgot for another link that will fail the
    // same way, for ever.
    expect(
      recoverySessionState({
        user: null,
        error: { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 },
      }),
    ).toBe("check_failed");
    expect(recoverySessionState({ user: null, error: { message: "internal server error", status: 500 } })).toBe(
      "check_failed",
    );
  });

  it("the two sentences say different things, and only one blames the link", () => {
    expect(RECOVERY_LINK_UNUSABLE).toMatch(/expire/i);
    expect(RECOVERY_LINK_UNUSABLE).toMatch(/once/i);
    expect(RECOVERY_LINK_UNUSABLE).toMatch(/browser/i);
    // "We could not check" must not claim the link is invalid or expired.
    expect(RECOVERY_CHECK_FAILED).not.toMatch(/invalid|expired|no longer valid/i);
    expect(RECOVERY_CHECK_FAILED).toMatch(/our end/i);
    expect(RECOVERY_CHECK_FAILED).not.toBe(RECOVERY_LINK_UNUSABLE);
  });

  it("the page binds the read error and routes all three states", () => {
    // The defect: `const { data } = await supabase.auth.getUser()` threw the
    // error away, so there were only two states and one of them lied.
    expect(RESET).not.toMatch(/const \{\s*data\s*\} = await supabase\.auth\.getUser\(\)/);
    expect(RESET).toMatch(/const \{\s*data,\s*error:\s*readError\s*\} = await supabase\.auth\.getUser\(\)/);
    expect(RESET).toContain("recoverySessionState({ user: data?.user ?? null, error: readError })");
    for (const state of ["ready", "check_failed"]) {
      expect(RESET, `no branch for ${state}`).toContain(`state === "${state}"`);
    }
    expect(RESET).toContain("RECOVERY_LINK_UNUSABLE");
    expect(RESET).toContain("RECOVERY_CHECK_FAILED");
  });

  it("the page never puts the provider's own text on screen", () => {
    // Was: setError(error.message) — "Auth session missing!", "New password
    // should be different from the old password", verbatim, to a member.
    // Any provider error object's own text, however it is wrapped. (The copy
    // from classifySignUp() arrives as outcome.message, which is ours.)
    expect(RESET).not.toMatch(/setError\([^)]*(?:[eE]rror|\berr)\.message/);
    expect(RESET).not.toMatch(/\{\s*\w*[eE]rror\.message\s*\}/);
    expect(RESET).toContain("logAndMask");
    expect(RESET).toContain("authErrorMessage(updateError, RESET_GENERIC_ERROR)");
  });

  it("names the two failures a reset actually hits instead of repeating them", () => {
    const sameAgain = authErrorMessage({ message: "New password should be different from the old password" });
    expect(sameAgain).toMatch(/already the password on this account/i);
    expect(sameAgain).not.toContain("New password should be different");

    const noSession = authErrorMessage({ name: "AuthSessionMissingError", message: "Auth session missing!" });
    expect(noSession).toMatch(/no longer active/i);
    expect(noSession).toMatch(/forgot password/i);
    expect(noSession).not.toMatch(/Auth session missing/);

    // And the reset surface has its own fallback, not the sign-in one.
    expect(RESET_GENERIC_ERROR).toMatch(/new password/i);
  });
});

describe("/auth/callback — every link shape has a destination and a reason", () => {
  it("a recovery or invite link lands on the password form, whatever `next` said", () => {
    // The owner edits the email templates in the Supabase dashboard. A template
    // that drops our ?next= used to mean a SUCCESSFUL reset link signed the
    // member in and dropped them on /account, never asking for a password —
    // and a roster account that never sets one is locked out again next visit.
    expect(linkNeedsPassword("recovery")).toBe(true);
    expect(linkNeedsPassword("invite")).toBe(true);
    expect(linkNeedsPassword("signup")).toBe(false);
    expect(linkNeedsPassword("email")).toBe(false);
    expect(linkNeedsPassword(null)).toBe(false);

    expect(verifiedLinkDestination({ isRecovery: true, next: "/account" })).toBe("/reset-password");
    expect(verifiedLinkDestination({ isRecovery: true, next: "/reset-password" })).toBe("/reset-password");
  });

  it("an ordinary confirmation link still goes where the member was headed", () => {
    expect(verifiedLinkDestination({ isRecovery: false, next: "/account" })).toBe("/account");
    expect(verifiedLinkDestination({ isRecovery: false, next: "/account/certification?package=remote" })).toBe(
      "/account/certification?package=remote",
    );
  });

  it("the route redirects to that destination, not to `next` directly", () => {
    expect(CALLBACK).toContain("const isRecovery = linkNeedsPassword(type) || next.startsWith(\"/reset-password\")");
    expect(CALLBACK).toContain("verifiedLinkDestination({ isRecovery, next })");
    expect(CALLBACK).toContain("return NextResponse.redirect(`${origin}${destination}`)");
    // The old success redirect is gone.
    expect(CALLBACK).not.toContain("return NextResponse.redirect(`${origin}${next}`)");
  });

  it("a link with no code and no token_hash is explained, not forwarded", () => {
    // Was: `if (!code && !tokenHash) return NextResponse.redirect(next)` — an
    // unauthenticated member sent to a gated page, bounced on by the
    // middleware, told nothing.
    expect(CALLBACK).not.toMatch(/!code && !tokenHash\) return NextResponse\.redirect/);
    expect(CALLBACK).toContain('failure(isRecovery ? "reset_link_invalid" : "link_incomplete")');
    expect(authLinkMessage("link_incomplete")).toMatch(/incomplete/i);
    expect(authLinkMessage("link_incomplete")).toMatch(/sign in/i);
  });

  it("EVERY reason string the route hands to failure() has member-facing copy", () => {
    // The ternaries matter: the existing suite's regex stops at the first
    // quoted string in a failure(...) call, so a reason added as the second arm
    // of a ternary was not covered. This reads all of them.
    const calls = [...CALLBACK.matchAll(/failure\(([^)]*)\)/g)].map((m) => m[1]);
    expect(calls.length, "no failure() calls found — the scan itself is broken").toBeGreaterThanOrEqual(5);
    const reasons = new Set(calls.flatMap((args) => [...args.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])));
    expect(reasons.size, "no reason strings found — the scan itself is broken").toBeGreaterThanOrEqual(4);
    expect(reasons.has("link_incomplete"), "the no-code case emits no reason").toBe(true);
    for (const reason of reasons) {
      expect(authLinkMessage(reason), `/auth/callback can emit ?error=${reason} with no copy`).toBeTruthy();
    }
    // And no copy is orphaned: every reason with copy is one a page renders.
    for (const reason of Object.keys(AUTH_LINK_REASONS)) {
      const rendered = reason === "reset_link_invalid" ? FORGOT.includes(reason) : true;
      expect(rendered, `${reason} has copy nothing shows`).toBe(true);
    }
  });

  it("/login turns a ?error= reason into that copy", () => {
    expect(LOGIN).toContain('authLinkMessage(params.get("error"))');
    // An unrecognized reason must not render an empty error box.
    expect(authLinkMessage("made_up")).toBeNull();
  });
});

describe("the roster accounts — helping them in without building a lookup oracle", () => {
  // Hundreds of auth.users rows exist with real addresses, no password, and no
  // notification (docs/MEMBER-DATA-REPORT.md, docs/LEGACY-IMPORT-RUNBOOK.md).
  // Their owners' first move is usually /signup or /login, and both have to
  // point them at /forgot — WITHOUT letting anyone test addresses against the
  // ABCAC member list.

  it("/signup renders ONE screen for 'email sent' and 'address already known'", () => {
    // The unified branch is the whole anti-enumeration measure.
    expect(SIGNUP).toContain('outcome.kind === "account_exists" || outcome.kind === "confirm_email"');
    // There is exactly one post-submit screen, and both halves of the copy are
    // inside it — not one screen each.
    const screenStart = SIGNUP.indexOf("if (done) {");
    const formStart = SIGNUP.indexOf('<div className="mx-auto w-full max-w-lg');
    expect(screenStart).toBeGreaterThan(0);
    expect(formStart).toBeGreaterThan(screenStart);
    const screen = SIGNUP.slice(screenStart, formStart);
    expect(screen).toContain("SIGNUP_PENDING_HEADLINE");
    expect(screen).toContain("SIGNUP_PENDING_NEW_DETAIL");
    expect(screen).toContain("ACCOUNT_EXISTS_DETAIL");
    expect(screen).toContain("/forgot?email=");
    // No second screen keyed on the outcome.
    expect(SIGNUP).not.toMatch(/if \(existingEmail\)/);
    expect(SIGNUP).not.toMatch(/ACCOUNT_EXISTS_HEADLINE/);
  });

  it("does not leak the outcome to the browser console either", () => {
    const branch = SIGNUP.slice(
      SIGNUP.indexOf('outcome.kind === "account_exists"'),
      SIGNUP.indexOf('if (outcome.kind === "error")'),
    );
    expect(branch.length).toBeGreaterThan(50);
    expect(branch).not.toMatch(/console\./);
    expect(branch).not.toMatch(/logAndMask/);
  });

  it("the copy names both possibilities and confirms neither", () => {
    expect(SIGNUP_PENDING_NEW_DETAIL).toMatch(/^If that address is new to ABCAC/);
    expect(ACCOUNT_EXISTS_DETAIL).toMatch(/^If ABCAC already holds a record/);
    // The old wording asserted it as a fact about the address that was typed.
    expect(ACCOUNT_EXISTS_DETAIL).not.toMatch(/ABCAC already has an account/i);
    expect(ACCOUNT_EXISTS_DETAIL).not.toMatch(/you already have an/i);
    expect(SIGNUP_PENDING_HEADLINE).not.toMatch(/already/i);
    // And it still tells them what to do (also pinned by tests/signup-flow).
    expect(ACCOUNT_EXISTS_DETAIL).toMatch(/do not create a second account/i);
    expect(ACCOUNT_EXISTS_DETAIL).toMatch(/set a password/i);
  });

  it("/forgot states the possibility without vouching for the address in the URL", () => {
    // /signup passes ?email=, and anyone can put any address there. The page
    // must not read as ABCAC confirming that this one is registered.
    expect(FORGOT).not.toContain("already has an account for");
    expect(FORGOT).not.toMatch(/>\s*\{prefillEmail\}|\{prefillEmail\}\s*</);
    const uses = [...FORGOT.matchAll(/prefillEmail/g)].length;
    expect(uses, "prefillEmail should be read once and used once, as the form's default only").toBe(2);
    expect(FORGOT).toContain("defaultValue={prefillEmail}");
    // The roster note is shown to every visitor, so it reveals nothing.
    expect(FORGOT).toMatch(/pre-created for everyone on the ABCAC certification roster/);
    // The sent confirmation stays non-committal.
    expect(FORGOT).toContain("If an account exists for that email");
  });

  it("/login tells everyone about the no-password case, not just the people it applies to", () => {
    expect(LOGIN_NO_PASSWORD_HINT).toMatch(/never set a password/i);
    expect(LOGIN_NO_PASSWORD_HINT).toMatch(/roster/i);
    // Copy that spoke about "that email" would only be sayable after a lookup.
    expect(LOGIN_NO_PASSWORD_HINT).not.toMatch(/that (email|address)|this address/i);
    expect(LOGIN).toContain("{LOGIN_NO_PASSWORD_HINT}");
    // Rendered unconditionally: the hint must not sit behind a state guard.
    const at = LOGIN.indexOf("{LOGIN_NO_PASSWORD_HINT}");
    expect(at).toBeGreaterThan(0);
    expect(LOGIN.slice(at - 400, at)).not.toMatch(/&&\s*\(?\s*$|\?\s*\(?\s*$/m);
    expect(LOGIN).toContain('<Link href="/forgot"');
  });
});

describe("what every entry form owes the person using it", () => {
  it("announces its error to a screen reader, in the same region that shows it", () => {
    for (const [name, src] of SURFACES) {
      expect(src, `${name} shows {error} with no role="alert"`).toMatch(/role="alert"[^>]*>\s*\{error\}/);
    }
  });

  it("has a pending state and cannot be submitted twice", () => {
    for (const [name, src] of SURFACES) {
      expect(src, `${name} has no disabled submit`).toContain("disabled={loading}");
      expect(src, `${name} does not mark the button busy`).toContain("aria-busy={loading}");
      expect(src, `${name} has no re-entry guard`).toMatch(/if \(loading\) return/);
      expect(src, `${name} never clears loading`).toContain("setLoading(false)");
    }
  });

  it("uses no alert() anywhere on the entry path (PR #201)", () => {
    for (const [name, src] of SURFACES) {
      expect(src, `${name} uses alert()`).not.toMatch(/(^|[^.\w])alert\(/);
      expect(src, `${name} uses confirm()`).not.toMatch(/(^|[^.\w])confirm\(/);
    }
    expect(CALLBACK).not.toMatch(/(^|[^.\w])alert\(/);
  });

  it("renders no date, so there is nothing to format the wrong way", () => {
    for (const [name, src] of [...SURFACES, ["/auth/callback", CALLBACK] as [string, string]]) {
      expect(src, `${name} calls toLocaleDateString`).not.toContain("toLocaleDateString");
    }
  });

  it("every surface masks its failures through the shared copy", () => {
    for (const [name, src] of SURFACES) {
      expect(src, `${name} does not mask`).toContain("logAndMask");
      expect(src, `${name} leaks the provider message`).not.toMatch(/setError\([^)]*(?:[eE]rror|\berr)\.message/);
    }
  });

  it("the standalone pages all carry the masthead, so nobody is stranded", () => {
    // These five routes sit outside every route group: src/app/layout.tsx is
    // the only layout above them (PR #202), so the way back to the site has to
    // be on the page itself.
    for (const [name, src] of SURFACES) {
      expect(src, `${name} has no way back to the site`).toContain("<AuthPageHeader />");
    }
  });
});
