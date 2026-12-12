/**
 * Journey 10 — the hand-off from the public site into the member portal.
 *
 * A signed-out visitor who follows a call to action on a public page is sent to
 * the portal gateway (or straight to sign-in) with the destination kept in
 * `next`, and lands on that destination after signing in. Also: the public
 * credential lookup and directory show the seeded holder.
 *
 * Sign-ins are kept to a handful: the auth service rate-limits them per IP.
 */
import { accounts, seed } from "../fixtures/accounts";
import { cardOf, expect, submitLogin, test, type Page } from "../fixtures/test";

const member = accounts.applicant;
const holder = accounts.holder;

/** Path + query of the current page. */
function here(page: Page): string {
  const url = new URL(page.url());
  return url.pathname + url.search;
}

/** Expect the gateway (/portal?next=…) for `destination`, and follow "Sign in" to /login?next=…. */
async function throughGatewayToLogin(page: Page, destination: string): Promise<void> {
  await page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 });
  expect(new URL(page.url()).searchParams.get("next")).toBe(destination);
  await expect(page.getByRole("heading", { name: "Manage your certification work in one place.", level: 1 })).toBeVisible();
  const expected = encodeURIComponent(destination);
  // Found by destination: the site header and footer have their own sign-in links.
  await expect(page.locator(`a[href="/signup?next=${expected}"]`).filter({ hasText: "Create an account" }).first()).toBeVisible();
  const signIn = page.locator(`a[href="/login?next=${expected}"]`).filter({ hasText: "Sign in" }).first();
  await expect(signIn).toBeVisible();
  await signIn.click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 60_000 });
  expect(new URL(page.url()).searchParams.get("next")).toBe(destination);
  await expect(page.getByRole("heading", { name: "Member Login", level: 1 })).toBeVisible();
}

/** Sign in on the current /login page and expect to land on `destination`. */
async function signInAndLand(page: Page, destination: string): Promise<void> {
  await submitLogin(page, member.email, member.password);
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 60_000 });
  expect(here(page)).toBe(destination);
}

test.describe("public page → gateway → sign in → destination", () => {
  test("Testing: in-person pre-registration keeps its query string through sign-in", async ({ page }) => {
    await page.goto("/testing");
    await page.getByRole("link", { name: "Start In-Person Pre-Registration" }).first().click();
    await throughGatewayToLogin(page, "/account/testing?mode=in_person");
    await signInAndLand(page, "/account/testing?mode=in_person");
    await expect(page.getByRole("heading", { name: "Pre-Register for Your Exam", level: 1 })).toBeVisible();
    await expect(page.getByRole("radio", { name: /In-person exam/ })).toBeChecked();
  });

  test("Renew: Start Your Renewal lands on the certification hub", async ({ page }) => {
    await page.goto("/certification-renewal");
    // The hero button of the same name scrolls to the renewal tracks; the closing one goes to the portal.
    await expect(page.getByRole("link", { name: "Start Your Renewal" }).first()).toHaveAttribute("href", "#renewal-tracks");
    await page.locator('a[href="/account/certification?path=renewal"]').filter({ hasText: "Start Your Renewal" }).first().click();
    await throughGatewayToLogin(page, "/account/certification?path=renewal");
    await signInAndLand(page, "/account/certification?path=renewal");
    await expect(page.getByRole("button", { name: /^Recertification/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("Apply: Begin Your Application and the package buttons carry their destinations", async ({ page }) => {
    await page.goto("/initial-certification");
    // Every portal CTA on the page points into /account (the middleware adds the gateway).
    await expect(page.getByRole("link", { name: "Sign In to Apply" }).first()).toHaveAttribute("href", "/account/certification?path=initial");
    await expect(page.getByRole("link", { name: "Continue with In-Person Package" }).first()).toHaveAttribute("href", "/account/certification?path=initial");
    // The hero button of the same name scrolls down the page; the closing one goes to the portal.
    await page.locator('a[href="/account/certification?path=initial"]').filter({ hasText: "Begin Your Application" }).first().click();
    await throughGatewayToLogin(page, "/account/certification?path=initial");
    // Not signed in here (see the note on sign-in limits); the next test covers the remaining CTAs the same way.
  });

  test("Testing remote and Renew document CTAs reach the gateway with next preserved", async ({ page }) => {
    await page.goto("/testing");
    await page.getByRole("link", { name: "Start Remote Pre-Registration" }).first().click();
    await page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/account/testing?mode=remote");

    await page.goto("/certification-renewal");
    await page.getByRole("link", { name: "Sign In to Submit Documents" }).first().click();
    await page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/account/certification?path=renewal");
  });

  test("Site header: Member Portal goes to the gateway for /account", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("banner").getByRole("link", { name: "Member Portal" }).first().click();
    await page.waitForURL((url) => url.pathname === "/portal", { timeout: 60_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/account");
  });
});

test.describe("store → sign in", () => {
  test("Store: Sign In to the Member Portal keeps the payments destination", async ({ page }) => {
    await page.goto("/store");
    await expect(page.getByRole("link", { name: "Create an Account" }).first()).toHaveAttribute("href", "/signup?next=%2Faccount%2Fpayments");
    const signIn = page.getByRole("link", { name: "Sign In to the Member Portal" }).first();
    await expect(signIn).toHaveAttribute("href", "/login?next=%2Faccount%2Fpayments");
    await signIn.click();
    await page.waitForURL((url) => url.pathname === "/login", { timeout: 60_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/account/payments");
    await signInAndLand(page, "/account/payments");
    await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible();
  });

  test("Store product: the sign-in button points at that product's portal workflow", async ({ page }) => {
    const response = await page.goto("/store/testing-for-licensure-with-azbbhe");
    expect(response?.status()).toBe(200);
    // No card form on the public site: the visitor is sent to sign in first.
    const signIn = page.getByRole("link", { name: /^Sign In to (Pay|Continue)$/ }).first();
    // This product is the in-person exam fee, so the form opens on that mode.
    await expect(signIn).toHaveAttribute("href", "/login?next=%2Faccount%2Ftesting%3Fmode%3Din_person");
    await expect(page.getByRole("link", { name: /Create Your Free Account/ }).first()).toHaveAttribute("href", "/signup?next=%2Faccount%2Ftesting%3Fmode%3Din_person");
    await signIn.click();
    await page.waitForURL((url) => url.pathname === "/login", { timeout: 60_000 });
    expect(new URL(page.url()).searchParams.get("next")).toBe("/account/testing?mode=in_person");
  });
});

test.describe("public credential lookup", () => {
  test("Verify: the holder's certification number shows Verified — Active", async ({ page }) => {
    await page.goto("/verify");
    // The two certification-number fields on this page carry distinct labels: the public lookup
    // and the written-verification request form further down.
    await expect(page.getByLabel("Look up a certification number", { exact: true })).toHaveCount(1);
    await expect(page.getByLabel("Counselor’s certification number", { exact: true })).toHaveCount(1);
    await expect(page.getByLabel("Certification number", { exact: true })).toHaveCount(0);
    const lookup = page.locator("form").filter({ has: page.getByRole("button", { name: "Look up" }) });
    await lookup.getByLabel("Look up a certification number", { exact: true }).fill(seed.holder.certNumber);
    await lookup.getByRole("button", { name: "Look up" }).click();
    await expect(page).toHaveURL(new RegExp(`/verify\\?.*cert=${encodeURIComponent(seed.holder.certNumber)}`));
    await expect(page.getByText("Verified — Active", { exact: true })).toBeVisible();
    await expect(page.getByText(holder.fullName, { exact: true }).first()).toBeVisible();
    const main = page.getByRole("main");
    await expect(main).toContainText(seed.holder.certType);
    await expect(main).toContainText(seed.holder.certNumber);
    // Nothing private is published.
    await expect(main).not.toContainText(holder.email);
  });

  test("Verify: an unknown number is reported as not found", async ({ page }) => {
    await page.goto("/verify?cert=E2E-NO-SUCH-NUMBER-000");
    await expect(page.getByText("No publicly listed credential found for that number")).toBeVisible();
    await expect(page.getByText("Verified — Active", { exact: true })).toHaveCount(0);
  });

  test("Directory: the holder is listed as Active with a link to verify", async ({ page }) => {
    await page.goto("/directory");
    await expect(page.getByRole("heading", { name: "Certified Counselor Directory", level: 1 })).toBeVisible();
    await page.getByLabel("Search by name").fill(holder.lastName);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/directory\\?.*q=${encodeURIComponent(holder.lastName)}`));

    const card = cardOf(page.getByRole("heading", { name: holder.fullName, level: 3 }).first());
    await expect(card).toBeVisible();
    await expect(card).toContainText("Active");
    await expect(card).toContainText(seed.holder.certNumber);
    const verify = card.getByRole("link", { name: "Verify this credential" }).first();
    await expect(verify).toHaveAttribute("href", new RegExp(`^/verify\\?cert=${encodeURIComponent(seed.holder.certNumber)}`));
    await verify.click();
    await expect(page.getByText("Verified — Active", { exact: true })).toBeVisible();

    // Members who are not credential holders are not in the directory.
    await page.goto(`/directory?q=${encodeURIComponent(accounts.applicant.lastName)}`);
    await expect(page.getByRole("heading", { name: accounts.applicant.fullName, level: 3 })).toHaveCount(0);
  });
});
