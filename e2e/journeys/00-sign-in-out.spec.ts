/**
 * Journey 1a — sign-in and sign-out for every seeded role.
 *
 * This is its own project ("signin") and runs before the `setup` project saves
 * the sessions the other journeys reuse. The portal's "Sign Out" calls
 * Supabase's default (global) sign-out, which ends every session of that
 * account on every device. Run in parallel with the other journeys it would
 * sign their saved sessions out from under them.
 */
import { accounts, MEMBER_ROLES, STAFF_ROLES } from "../fixtures/accounts";
import { adminMenu, expect, login, portalMenu, signOut, submitLogin, test } from "../fixtures/test";

test.describe("sign-in and sign-out", () => {
  for (const role of MEMBER_ROLES) {
    test(`${role} signs in to the member portal and signs out`, async ({ page }) => {
      const account = accounts[role];
      await login(page, account);
      await expect(page).toHaveURL(/\/account$/);
      await expect(page.getByRole("heading", { name: `Welcome back, ${account.firstName}` })).toBeVisible();
      await expect(page.getByRole("link", { name: account.fullName })).toBeVisible();
      // Members get no route into the Admin Console.
      await expect(page.getByRole("link", { name: "Admin Console" })).toHaveCount(0);
      await expect(portalMenu(page).getByRole("link", { name: "Continuing Education Unit Tracker" })).toBeVisible();

      await signOut(page);
      await page.goto("/account");
      await expect(page).toHaveURL(/\/portal\?next=%2Faccount$/);
    });
  }

  for (const role of STAFF_ROLES) {
    test(`${role} signs in and reaches the Admin Console`, async ({ page }) => {
      const account = accounts[role];
      await login(page, account);
      // Login always lands on the member portal; staff get an Admin Console link.
      await expect(page).toHaveURL(/\/account$/);
      await page.getByRole("link", { name: "Admin Console" }).first().click();
      await expect(page).toHaveURL(/\/admin$/);
      await expect(page.getByRole("heading", { name: "Command center", level: 1 })).toBeVisible();
      await expect(adminMenu(page).getByRole("link", { name: "Account Approvals" })).toBeVisible();
      await expect(page.getByText(role === "superadmin" ? "Superadmin" : "Admin", { exact: true }).first()).toBeVisible();
      await expect(page.getByText(account.fullName).first()).toBeVisible();

      await page.goto("/account");
      await signOut(page);
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);
    });
  }

  test("a wrong password shows the sign-in error and stays on the login page", async ({ page }) => {
    await page.goto("/login");
    await submitLogin(page, accounts.holder.email, "definitely-not-the-password");
    await expect(page.getByText("Invalid login credentials")).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    // The password never ends up in the address bar.
    expect(page.url()).not.toContain("definitely-not-the-password");
    await page.goto("/account");
    await expect(page).toHaveURL(/\/portal\?next=%2Faccount$/);
  });

  test("sign-in honours ?next= and ignores an external one", async ({ page }) => {
    await login(page, accounts.holder, { next: "/account/ceus" });
    await expect(page).toHaveURL(/\/account\/ceus$/);
    await signOut(page);

    await login(page, accounts.holder, { next: "https://example.com/steal" });
    await expect(page).toHaveURL(/\/account$/);
  });
});
