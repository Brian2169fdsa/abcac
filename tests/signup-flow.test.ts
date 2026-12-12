import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  ACCOUNT_EXISTS_DETAIL,
  AUTH_LINK_REASONS,
  SIGNIN_GENERIC_ERROR,
  SIGNUP_GENERIC_ERROR,
  authErrorMessage,
  authLinkMessage,
  classifySignUp,
  isExistingAccountError,
} from "@/lib/auth-feedback";
import {
  accountApprovalState,
  approvalRequired,
  describeAccountApproval,
  isApprovalGateExempt,
} from "@/lib/account-approval";

// ---------------------------------------------------------------------------
// THE SIGN-UP PATH — a credential holder arrives, creates an account, and ends
// up inside the portal.
//
// These tests cover the decisions, not the markup: what a duplicate email does,
// what the member is told when Supabase fails, where /auth/callback sends
// someone, and the state machine a brand-new account walks through.
// ---------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, "..");
const source = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

describe("a duplicate email — the 312 pre-created roster accounts", () => {
  // scripts/invite-legacy-members.ts --create-only made an auth.users row for
  // everyone on the legacy roster, with no password and no notification. When
  // one of them signs up, Supabase answers in one of two shapes depending on
  // the project's "Confirm email" setting, and NEITHER may read as success.

  it("reads the confirm-email-ON shape: no error, a user with no identities", () => {
    // Supabase's anti-enumeration response. No email is sent, so "check your
    // inbox" would be a dead end.
    expect(classifySignUp({ error: null, user: { identities: [] }, session: null })).toEqual({
      kind: "account_exists",
    });
  });

  it("reads the confirm-email-OFF shape: \"User already registered\"", () => {
    expect(
      classifySignUp({ error: { message: "User already registered", code: "user_already_exists" } }),
    ).toEqual({ kind: "account_exists" });
  });

  it("recognizes every wording Supabase uses for an address that already has an account", () => {
    for (const error of [
      { message: "User already registered" },
      { message: "A user with this email address has already been registered" },
      { code: "user_already_exists", message: "" },
      { code: "email_exists", message: "" },
    ]) {
      expect(isExistingAccountError(error)).toBe(true);
    }
    expect(isExistingAccountError({ message: "Invalid login credentials" })).toBe(false);
    expect(isExistingAccountError(null)).toBe(false);
  });

  it("points the member at password reset, not at a second account", () => {
    expect(ACCOUNT_EXISTS_DETAIL).toMatch(/password/i);
    expect(ACCOUNT_EXISTS_DETAIL).toMatch(/do not create a second account/i);
    // And the signup page sends them to /forgot with the address pre-filled.
    const page = source("src/app/signup/page.tsx");
    expect(page).toContain("classifySignUp");
    expect(page).toContain("/forgot?email=");
    // The raw provider message is never put on screen.
    expect(page).not.toContain("setError(error.message)");
  });

  it("pre-fills the address on /forgot so a member who was never told can act", () => {
    const forgot = source("src/app/forgot/page.tsx");
    expect(forgot).toContain('params.get("email")');
    expect(forgot).toContain("defaultValue={prefillEmail}");
  });
});

describe("what else a signUp() result means", () => {
  it("goes straight to the portal when Supabase returns a session (confirm email OFF)", () => {
    expect(
      classifySignUp({ error: null, user: { identities: [{ provider: "email" }] }, session: { access_token: "x" } }),
    ).toEqual({ kind: "signed_in" });
    // The page must actually route, instead of promising an email that the
    // project does not send.
    expect(source("src/app/signup/page.tsx")).toContain("router.push(nextPath)");
  });

  it("shows \"check your email\" only when a real identity was created", () => {
    expect(
      classifySignUp({ error: null, user: { identities: [{ provider: "email" }] }, session: null }),
    ).toEqual({ kind: "confirm_email" });
  });

  it("never promises an email when nothing came back at all", () => {
    expect(classifySignUp({})).toEqual({ kind: "error", message: SIGNUP_GENERIC_ERROR });
  });

  it("masks a failing signup behind plain copy", () => {
    const outcome = classifySignUp({ error: { message: "Database error saving new user", status: 500 } });
    expect(outcome.kind).toBe("error");
    expect(outcome.kind === "error" && outcome.message).toMatch(/could not finish creating your account/i);
  });
});

describe("error masking — members never read provider or Postgres text", () => {
  const raw = [
    "Database error saving new user",
    'new row for relation "profiles" violates check constraint "profiles_cert_status_check"',
    "duplicate key value violates unique constraint \"profiles_email_key\"",
    "Invalid login credentials",
    "Email not confirmed",
    "For security purposes, you can only request this after 51 seconds",
    "Password should be at least 6 characters",
    "Signups not allowed for this instance",
    "Unable to validate email address: invalid format",
    "connection refused reading from upstream",
  ];

  it("returns one of our own sentences for every failure, never the input", () => {
    for (const message of raw) {
      const shown = authErrorMessage({ message });
      expect(shown).not.toContain(message);
      expect(shown).not.toMatch(/relation|constraint|duplicate key|postgres|supabase|upstream/i);
      expect(shown.length).toBeGreaterThan(20);
    }
  });

  it("gives actionable copy for the two failures a new member actually hits", () => {
    expect(authErrorMessage({ message: "Invalid login credentials" })).toMatch(/email or password/i);
    expect(authErrorMessage({ message: "Email not confirmed" })).toMatch(/confirmation link/i);
  });

  it("falls back to generic copy for anything unrecognized", () => {
    expect(authErrorMessage({ message: "???" })).toBe(SIGNIN_GENERIC_ERROR);
    expect(authErrorMessage({ message: "???" }, SIGNUP_GENERIC_ERROR)).toBe(SIGNUP_GENERIC_ERROR);
    expect(authErrorMessage(null)).toBe(SIGNIN_GENERIC_ERROR);
  });

  it("is what the three auth pages and the onboarding form use", () => {
    for (const file of ["src/app/login/page.tsx", "src/app/forgot/page.tsx"]) {
      const src = source(file);
      expect(src).toContain("authErrorMessage(error)");
      expect(src).toContain("logAndMask");
      expect(src).not.toContain("setError(error.message)");
    }
    const onboarding = source("src/components/onboarding-flow.tsx");
    expect(onboarding).toContain("logAndMask(");
    // The old raw-message branch must not come back.
    expect(onboarding).not.toContain("err instanceof Error ? err.message");
  });
});

describe("/auth/callback — where an email link lands", () => {
  const route = source("src/app/auth/callback/route.ts");

  it("exchanges a PKCE code and an OTP token_hash for a cookie session", () => {
    expect(route).toContain("exchangeCodeForSession(code)");
    expect(route).toContain("verifyOtp({ token_hash: tokenHash");
    // Signup confirmation and admin invite links both arrive as OTP types.
    for (const type of ["signup", "invite", "recovery", "magiclink", "email"]) {
      expect(route).toContain(`"${type}"`);
    }
  });

  it("handles the provider rejecting the link instead of falling through to a gated page", () => {
    // Supabase redirects HERE with ?error=access_denied&error_code=otp_expired
    // when the link is stale. Before this branch existed the route redirected
    // to `next` with no session, so the member was bounced to /portal with no
    // explanation.
    expect(route).toContain('searchParams.get("error")');
    expect(route).toContain("link_expired");
  });

  it("sends a recovery failure to /forgot and everything else to /login", () => {
    expect(route).toContain('const target = isRecovery ? "/forgot" : "/login"');
    expect(route).toContain('next.startsWith("/reset-password")');
  });

  it("only ever redirects inside the site", () => {
    expect(route).toContain("safeInternalPath(searchParams.get(\"next\"))");
  });

  it("every reason the route emits has member-facing copy", () => {
    const reasons = [...route.matchAll(/failure\((?:[^)]*?)"([a-z_]+)"/g)].map((m) => m[1]);
    const emitted = new Set([
      ...reasons,
      // The ternaries above also emit these.
      "reset_link_invalid",
      "link_invalid",
      "link_expired",
      "auth",
    ]);
    for (const reason of emitted) {
      expect(authLinkMessage(reason), `no copy for ?error=${reason}`).toBeTruthy();
    }
    expect(authLinkMessage("something_else")).toBeNull();
    expect(authLinkMessage(null)).toBeNull();
  });

  it("the pages that receive those reasons read them from the shared list", () => {
    expect(source("src/app/login/page.tsx")).toContain("authLinkMessage(params.get(\"error\"))");
    expect(source("src/app/forgot/page.tsx")).toContain('params.get("error") === "reset_link_invalid"');
    expect(Object.keys(AUTH_LINK_REASONS)).toContain("reset_link_invalid");
  });
});

describe("the gate, walked as a sequence for a brand-new account", () => {
  // The profile a public signup gets from handle_new_user (migration 021):
  // account_status 'pending', nothing submitted yet.
  const gateOn = { approvalRequired: approvalRequired(undefined) };

  it("step 1 — fresh signup is registration_incomplete and the gate is closed", () => {
    const fresh = { account_status: "pending", account_submitted_at: null };
    expect(accountApprovalState(fresh, gateOn)).toBe("registration_incomplete");
    // Middleware: anything under /account that is not exempt bounces.
    expect(isApprovalGateExempt("/account")).toBe(false);
  });

  it("step 2 — the page it bounces to is itself exempt, so there is no loop", () => {
    const target = describeAccountApproval("registration_incomplete")!.actionHref;
    expect(target).toBe("/account/onboarding");
    // THE LOOP TEST: the gate's destination must be reachable through the gate.
    expect(isApprovalGateExempt(target)).toBe(true);
    // And the middleware strips the query string when it redirects, so the
    // exact-match exemption above is what gets tested on the next request.
    expect(source("src/middleware.ts")).toContain('redirectTo("/account/onboarding")');
    expect(source("src/middleware.ts")).toContain("target.search = \"\"");
  });

  it("every state the gate can hold sends the member somewhere the gate allows", () => {
    for (const state of ["registration_incomplete", "under_review", "changes_requested", "on_hold"] as const) {
      const href = describeAccountApproval(state)!.actionHref;
      // Either an exempt portal path or a public page — never a gated one.
      const allowed = isApprovalGateExempt(href) || !href.startsWith("/account");
      expect(allowed, `${state} -> ${href} would bounce`).toBe(true);
    }
  });

  it("step 3 — submitting onboarding moves the account to under_review", () => {
    // What the form writes (src/components/onboarding-flow.tsx).
    const submitted = { account_status: "pending", account_submitted_at: "2026-12-12T18:00:00Z" };
    expect(accountApprovalState(submitted, gateOn)).toBe("under_review");
    // Still not approved: the gate stays shut until staff act. That is the
    // design, not a bug — the member is told so.
    expect(describeAccountApproval("under_review")!.detail).toMatch(/emailed when your account is approved/i);
  });

  it("step 4 — staff approval is what opens the portal", () => {
    expect(accountApprovalState({ account_status: "approved" }, gateOn)).toBe("approved");
    expect(describeAccountApproval("approved")).toBeNull();
    // The onboarding page then stops showing the form.
    expect(source("src/app/(portal)/account/onboarding/page.tsx")).toContain(
      'profile?.account_status === "approved") redirect("/account")',
    );
  });

  it("a rejected account can resubmit — it is not parked on a page it cannot leave", () => {
    expect(accountApprovalState({ account_status: "rejected" }, gateOn)).toBe("changes_requested");
    expect(isApprovalGateExempt(describeAccountApproval("changes_requested")!.actionHref)).toBe(true);
    // The guard trigger lets a member move their own status back to 'pending'
    // and nothing else (migration 036).
    const guard = source("supabase/migrations/036_guard_profile_member_columns.sql");
    expect(guard).toContain("NEW.account_status <> 'pending'");
  });

  it("with the gate switched off, a brand-new signup has the whole portal", () => {
    expect(
      accountApprovalState({ account_status: "pending", account_submitted_at: null }, { approvalRequired: false }),
    ).toBe("approved");
  });
});

describe("profile creation — the row every portal page needs", () => {
  const initial = source("supabase/migrations/001_initial_schema.sql");
  const latest = source("supabase/migrations/021_signup_cert_numbers.sql");

  it("is a trigger on auth.users, not application code", () => {
    expect(initial).toContain("AFTER INSERT ON auth.users");
    expect(initial).toContain("EXECUTE FUNCTION public.handle_new_user()");
  });

  it("the current version of the function fills the profile and marks it pending", () => {
    expect(latest).toContain("INSERT INTO public.profiles");
    expect(latest).toContain("'pending'");
    for (const key of ["first_name", "last_name", "phone", "cert_status", "cert_numbers"]) {
      expect(latest).toContain(`raw_user_meta_data->>'${key}'`);
    }
    // And the notification-preferences row, so the portal's prefs page has one.
    expect(latest).toContain("INSERT INTO public.notification_preferences");
  });

  it("the signup form sends exactly the metadata keys the trigger reads", () => {
    const page = source("src/app/signup/page.tsx");
    // The `data:` object passed to signUp() becomes raw_user_meta_data.
    const metadata = page.slice(page.indexOf("data: {"), page.indexOf("emailRedirectTo"));
    for (const key of ["first_name", "last_name", "phone", "cert_status", "cert_numbers"]) {
      expect(metadata, `signUp metadata is missing ${key}`).toContain(key);
    }
  });

  it("onboarding notices an update that matched no row instead of reporting success", () => {
    // PostgREST does not error on an UPDATE that matches nothing, so a member
    // with no profiles row would otherwise submit forever with no feedback.
    const onboarding = source("src/components/onboarding-flow.tsx");
    expect(onboarding).toContain('.select("id")');
    expect(onboarding).toContain("if (!updated)");
    expect(onboarding).toContain(".insert({ id: user.id, email: user.email");
  });
});
