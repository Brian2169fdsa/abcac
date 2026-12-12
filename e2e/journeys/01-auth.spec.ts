/**
 * Journey 1 — authentication and access control.
 *
 * Runs signed out; every test signs in (or not) itself. Nothing here signs OUT:
 * the sign-in / sign-out tests live in 00-sign-in-out.spec.ts (see the note there).
 */
import { accounts } from "../fixtures/accounts";
import { RUN_ID } from "../fixtures/env";
import { signupAccount } from "../fixtures/run-data";
import { latestMailLink, MAILPIT_URL } from "../fixtures/mail";
import { expect, hydrated, login, portalMenu, submitLogin, test } from "../fixtures/test";

test.describe("sign-up", () => {
  test("a new visitor registers and lands in the pending-approval state", async ({ page }) => {
    await page.goto("/signup");
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    const submit = page.getByRole("button", { name: "Create Account" });
    await hydrated(submit);

    await page.getByLabel(/^First name/).fill(signupAccount.firstName);
    await page.getByLabel(/^Last name/).fill(signupAccount.lastName);
    await page.getByLabel(/^Email/).fill(signupAccount.email);
    await page.getByLabel(/^Phone/).fill("(480) 555-0100");
    await expect(page.getByLabel("I am…")).toHaveValue("applying");
    await page.getByLabel(/^Password/).fill(signupAccount.password);
    await page.getByLabel(/^Confirm/).fill(signupAccount.password);

    // The terms box is required.
    await submit.click();
    await expect(page.getByText("Please agree to the Code of Ethics and Terms of Use.")).toBeVisible();
    await page.getByRole("checkbox", { name: /I agree to the ABCAC/ }).check();
    await submit.click();

    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await expect(page.getByText("We sent a confirmation link to verify your address.")).toBeVisible();
    const toSignIn = page.getByRole("link", { name: /Go to sign in/ });
    await expect(toSignIn).toHaveAttribute("href", "/login?next=%2Faccount");
    await toSignIn.click();
    await expect(page).toHaveURL(/\/login\?next=%2Faccount$/);

    // Sign in with the new account. With email confirmation ON the stack
    // refuses until the emailed link is used (followed below, from the local
    // mail catcher). With it OFF the account goes straight to onboarding.
    await submitLogin(page, signupAccount.email, signupAccount.password);
    const unconfirmed = page.getByText(/email not confirmed/i);
    await expect(async () => {
      const left = new URL(page.url()).pathname !== "/login";
      expect(left || (await unconfirmed.isVisible())).toBe(true);
    }).toPass({ timeout: 60_000 });

    if (await unconfirmed.isVisible()) {
      // Confirmation is on: follow the emailed link out of the local mail catcher.
      if (!MAILPIT_URL) {
        test.info().annotations.push({ type: "note", description: "Email confirmation is ON and the mail catcher is disabled (E2E_MAILPIT_URL=off): stopped at 'Email not confirmed'. Journey 9 will approve the seeded pending account instead." });
        return;
      }
      const link = await latestMailLink(page.request, signupAccount.email, /\/auth\/confirm\?/);
      expect(link, "the confirmation email must arrive in the mail catcher and link to /auth/confirm").not.toBeNull();
      if (!link) return;
      expect(new URL(link).searchParams.get("type")).toBe("signup");
      // Open it on the app under test whatever host the email names.
      const emailed = new URL(link);
      await page.goto(emailed.pathname + emailed.search);
      await expect(page.getByRole("heading", { name: "Continue to the member portal", level: 1 })).toBeVisible();
      await page.getByRole("button", { name: "Continue" }).click();
      // Continue verifies the link and signs the new member in: no second trip through /login.
      await page.waitForURL((url) => url.pathname.startsWith("/account"), { timeout: 60_000 });
    }

    // Not approved yet → every /account page is the registration page.
    await expect(page).toHaveURL(/\/account\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Complete your registration", level: 1 })).toBeVisible();
    await expect(portalMenu(page).getByText("Your account is awaiting ABCAC approval.")).toBeVisible();
    await expect(portalMenu(page).getByRole("link", { name: "Complete Your Profile" })).toBeVisible();
    await expect(portalMenu(page).getByRole("link", { name: "Renewals" })).toHaveCount(0);

    const approve = page.getByRole("button", { name: "Submit for Approval" });
    await hydrated(approve);
    await expect(page.getByLabel(/^First name/)).toHaveValue(signupAccount.firstName);
    await expect(page.getByLabel(/^Last name/)).toHaveValue(signupAccount.lastName);
    await page.getByLabel("Address").fill("100 E2E Test Way");
    await page.getByLabel("City").fill("Phoenix");
    await page.getByLabel("ZIP").fill("85001");
    await approve.click();

    await expect(page.getByRole("heading", { name: "Your account is under review" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit for Approval" })).toHaveCount(0);

    // Still gated after submitting.
    await page.goto("/account/ceus");
    await expect(page).toHaveURL(/\/account\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Your account is under review" })).toBeVisible();
  });

  test("sign-up from a specific page: the confirmation email carries the destination through Continue", async ({ page }) => {
    test.skip(!MAILPIT_URL, "Needs the local mail catcher to read the confirmation email.");
    // A visitor pressed "Apply" for CADAC on the public site and chose "Create an account".
    const destination = "/account/forms?workflow=initial%3Acadac";
    const visitor = { email: `e2e-signup-dest${RUN_ID}@test.local`, lastName: `E2Edest${RUN_ID}` };
    await page.goto(`/signup?next=${encodeURIComponent(destination)}`);
    const submit = page.getByRole("button", { name: "Create Account" });
    await hydrated(submit);
    await page.getByLabel(/^First name/).fill("Dana");
    await page.getByLabel(/^Last name/).fill(visitor.lastName);
    await page.getByLabel(/^Email/).fill(visitor.email);
    await page.getByLabel(/^Password/).fill(signupAccount.password);
    await page.getByLabel(/^Confirm/).fill(signupAccount.password);
    await page.getByRole("checkbox", { name: /I agree to the ABCAC/ }).check();
    await submit.click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    // The sign-in link on this page keeps the destination too.
    await expect(page.getByRole("link", { name: /Go to sign in/ })).toHaveAttribute("href", `/login?next=${encodeURIComponent(destination)}`);

    const link = await latestMailLink(page.request, visitor.email, /\/auth\/confirm\?/);
    expect(link, "the confirmation email must arrive in the mail catcher and link to /auth/confirm").not.toBeNull();
    if (!link) return;
    test.info().annotations.push({ type: "note", description: `Confirmation link in the email: ${link}` });
    const emailed = new URL(link);
    expect(emailed.searchParams.get("type")).toBe("signup");
    // The template passes the app's emailRedirectTo as redirect_to; the destination is the `next` inside it.
    const redirectTo = emailed.searchParams.get("redirect_to");
    expect(redirectTo, "the link carries redirect_to").toBeTruthy();
    const inner = new URL(redirectTo!);
    expect(inner.pathname).toBe("/auth/callback");
    expect(inner.searchParams.get("next")).toBe(destination);

    // Open it on the app under test whatever host the email names.
    await page.goto(emailed.pathname + emailed.search);
    await expect(page.getByRole("heading", { name: "Continue to the member portal", level: 1 })).toBeVisible();
    // The Continue form posts the destination itself, not the wrapper URL.
    await expect(page.locator('input[name="next"]')).toHaveValue(destination);
    const verified = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/auth/confirm");
    await page.getByRole("button", { name: "Continue" }).click();
    const answer = await verified;
    expect(answer.status()).toBe(303);
    const sentTo = new URL(answer.headers()["location"] ?? "", page.url());
    // Continue verifies the link and sends the new member to the page they were heading for.
    expect(sentTo.pathname + sentTo.search).toBe(destination);

    // Application packets are open to an account that staff have not approved yet (the middleware
    // exempts /account/forms from the approval hold), so the new member lands on the CADAC
    // application itself, not on the registration page.
    await page.waitForURL((url) => url.pathname.startsWith("/account"), { timeout: 60_000 });
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(destination);
    await expect(page.getByRole("heading", { name: "CADAC Initial Certification", level: 1 })).toBeVisible();
    // Still an unapproved account: the rest of the portal is held at registration.
    await expect(portalMenu(page).getByText("Your account is awaiting ABCAC approval.")).toBeVisible();
    await page.goto("/account/applications");
    await expect(page).toHaveURL(/\/account\/onboarding$/);
  });

  test("sign-up validates the password before calling the server", async ({ page }) => {
    await page.goto("/signup");
    const submit = page.getByRole("button", { name: "Create Account" });
    await hydrated(submit);
    await page.getByLabel(/^First name/).fill("Short");
    await page.getByLabel(/^Last name/).fill("Password");
    await page.getByLabel(/^Email/).fill(`e2e-never-created-${RUN_ID}@test.local`);
    await page.getByLabel(/^Password/).fill("Test-Passw0rd!");
    await page.getByLabel(/^Confirm/).fill("Different-Passw0rd!");
    await page.getByRole("checkbox", { name: /I agree to the ABCAC/ }).check();
    await submit.click();
    await expect(page.getByText("Passwords do not match.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Check your email" })).toHaveCount(0);

    // Holders must give a certification number.
    await page.getByLabel(/^Confirm/).fill("Test-Passw0rd!");
    await page.getByLabel("I am…").selectOption("active_holder");
    await expect(page.getByLabel("Certification number 1")).toBeVisible();
    await submit.click();
    await expect(page.getByText("Please enter at least one certification number.")).toBeVisible();
  });
});

test.describe("forgot password", () => {
  test("the reset form submits and shows the neutral confirmation", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/forgot$/);
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    const submit = page.getByRole("button", { name: "Send Reset Link" });
    await hydrated(submit);
    // An address with no account: same message, and no email is sent.
    await page.getByLabel("Email").fill(`e2e-nobody-${RUN_ID}@test.local`);
    await submit.click();
    await expect(page.getByText("If an account exists for that email, we've sent a password reset link.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/login");
  });

  test("the expired-link banner is shown on /forgot?error=reset_link_invalid", async ({ page }) => {
    await page.goto("/forgot?error=reset_link_invalid");
    await expect(page.getByRole("alert").filter({ hasText: "That link is no longer valid." })).toBeVisible();
  });
});

test.describe("gated areas when signed out", () => {
  test("/account redirects to the portal gateway with next preserved", async ({ page }) => {
    await page.goto("/account");
    await expect(page).toHaveURL(/\/portal\?next=%2Faccount$/);
    await expect(page.getByRole("heading", { name: "Manage your certification work in one place." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/login?next=%2Faccount");
    await expect(page.getByRole("link", { name: /Create an account/ })).toHaveAttribute("href", "/signup?next=%2Faccount");

    await page.goto("/account/invoices");
    await expect(page).toHaveURL(/\/portal\?next=%2Faccount%2Finvoices$/);
  });

  test("/admin redirects to login with next preserved", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);
    await expect(page.getByRole("heading", { name: "Member Login" })).toBeVisible();

    await page.goto("/admin/members");
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fmembers$/);
  });

  test("signed-out API routes refuse", async ({ request }) => {
    const exportResponse = await request.get("/account/export", { maxRedirects: 0 });
    expect(exportResponse.status()).toBe(307);
    expect(new URL(exportResponse.headers()["location"], "http://x").pathname + new URL(exportResponse.headers()["location"], "http://x").search).toBe("/portal?next=%2Faccount%2Fexport");
    const csv = await request.get("/api/admin/export/members", { maxRedirects: 0 });
    expect(csv.status()).toBe(403);
    const certificate = await request.get("/api/account/certificate/00000000-0000-4000-8000-000000000000", { maxRedirects: 0 });
    expect(certificate.status()).toBe(401);
  });
});

test.describe("role boundaries", () => {
  test("a member is refused at /admin and sent back to the portal", async ({ page }) => {
    await login(page, accounts.applicant);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole("heading", { name: "Command center" })).toHaveCount(0);

    await page.goto("/admin/members");
    await expect(page).toHaveURL(/\/account$/);

    const csv = await page.request.get("/api/admin/export/members");
    expect(csv.status()).toBe(403);
  });

  test("a pending account only sees the pending-approval experience", async ({ page }) => {
    const pending = accounts.pending;
    await login(page, pending);
    await expect(page).toHaveURL(/\/account\/onboarding$/);
    await expect(page.getByRole("heading", { name: "Complete your registration", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your account is under review" })).toBeVisible();
    await expect(page.getByText("You'll receive an email once your account is approved.")).toBeVisible();

    // Minimal menu, with the reason.
    await expect(portalMenu(page).getByText("Your account is awaiting ABCAC approval.")).toBeVisible();
    await expect(portalMenu(page).getByRole("link", { name: "Complete Your Profile" })).toBeVisible();
    await expect(portalMenu(page).getByRole("link", { name: "Invoices & Receipts" })).toHaveCount(0);

    // Every other portal page bounces back to the registration page.
    for (const path of ["/account", "/account/ceus", "/account/invoices", "/account/certifications"]) {
      await page.goto(path);
      await expect(page, `${path} must be gated`).toHaveURL(/\/account\/onboarding$/);
    }
    // And the Admin Console is closed.
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/account\/onboarding$/);
  });
});

test.describe("/auth/confirm email links", () => {
  test("GET with a recovery token shows the Continue page and does not verify", async ({ page }) => {
    const response = await page.goto("/auth/confirm?token_hash=e2e-not-a-real-token&type=recovery");
    expect(response?.status()).toBe(200);
    expect(response?.headers()["cache-control"]).toContain("no-store");
    await expect(page.getByRole("heading", { name: "Choose your password" })).toBeVisible();
    await expect(page.getByText("Press Continue to choose the password for your ABCAC member portal account.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(page.locator('form[method="post"][action="/auth/confirm"] input[name="token_hash"]')).toHaveValue("e2e-not-a-real-token");
    await expect(page.locator('input[name="type"]')).toHaveValue("recovery");
    // No script on the page: nothing can auto-submit the one-time token.
    await expect(page.locator("script")).toHaveCount(0);

    // Continue POSTs the (fake) token; a rejected password link goes back to /forgot.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/forgot\?error=reset_link_invalid$/);
    await expect(page.getByRole("alert").filter({ hasText: "That link is no longer valid." })).toBeVisible();
  });

  test("GET with a signup token shows the member-portal Continue page and carries next", async ({ page }) => {
    await page.goto("/auth/confirm?token_hash=e2e-not-a-real-token&type=signup&next=%2Faccount%2Fceus");
    await expect(page.getByRole("heading", { name: "Continue to the member portal" })).toBeVisible();
    await expect(page.locator('input[name="next"]')).toHaveValue("/account/ceus");

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    await expect(page.getByText(/That sign-in link is invalid, has expired/)).toBeVisible();
  });

  test("an unknown link type is rejected without showing Continue", async ({ page }) => {
    await page.goto("/auth/confirm?token_hash=e2e-not-a-real-token&type=bogus");
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
  });
});
