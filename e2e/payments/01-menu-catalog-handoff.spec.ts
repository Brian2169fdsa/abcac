/**
 * Payments ON, part 1: what a member is offered.
 *   - the portal menu shows Payments and Certification Sync;
 *   - the catalog and the test price map agree (every gap is named, none is silent);
 *   - every public store page hands off to the right place in the portal.
 */
import {
  CATALOG, KNOWN_UNPRICED, PASSWORD, TEST_PRICE_MAP, cents, createAccount, expect, expectCheckoutFor, hydrated, paymentsSuite,
  proceedOnPaymentsPage, signedIn, stub, test, type TestAccount,
} from "./fixtures";
import { portalMenu } from "../fixtures/test";

paymentsSuite();

/** Where each store page sends a signed-out visitor (src/lib/portal-routing.ts getProductPortalDestination). */
const HANDOFF: Record<string, { button: "Sign In to Pay" | "Sign In to Continue"; next: string }> = {
  "initial-certification-full-application-exam-fee": { button: "Sign In to Continue", next: "/account/certification" },
  "initial-certification-full-application-exam-fee-remote-proctored-exam": { button: "Sign In to Continue", next: "/account/certification" },
  "certification-certification-only-fee-already-passed-icrc-exam": { button: "Sign In to Continue", next: "/account/certification" },
  "peer-recovery-associate-application-fee": { button: "Sign In to Continue", next: "/account/forms?workflow=initial%3Apra" },
  "certification-renewal-2-year-credential-renewal-fee": { button: "Sign In to Continue", next: "/account/certification" },
  "certification-sync": { button: "Sign In to Continue", next: "/account/certification-sync" },
  "printed-certificate-copy": { button: "Sign In to Pay", next: "/account/payments?product=printed-certificate-copy" },
  "icrc-reciprocity-transfer": { button: "Sign In to Continue", next: "/account/requests#reciprocity" },
  "testing-for-licensure-with-azbbhe": { button: "Sign In to Continue", next: "/account/testing?mode=in_person" },
  "testing-for-licensure-with-azbbhe-remote-proctored-exam": { button: "Sign In to Continue", next: "/account/testing?mode=remote" },
  "ceu-workshop-endorsement-up-to-8-contact-hours": { button: "Sign In to Continue", next: "/account/forms?workflow=ceu%3Aworkshop" },
  "ceu-workshop-endorsement-9-15-contact-hours": { button: "Sign In to Continue", next: "/account/forms?workflow=ceu%3Aworkshop" },
  "ceu-workshop-endorsement-more-than-15-contact-hours": { button: "Sign In to Continue", next: "/account/forms?workflow=ceu%3Aworkshop" },
  "annual-credential-fee-approved-ceu-providers": { button: "Sign In to Pay", next: "/account/payments?product=annual-credential-fee-approved-ceu-providers" },
};

let member: TestAccount;
test.beforeAll(async () => {
  member = await createAccount("member-menu");
});

test("the member menu shows Payments and Certification Sync", async ({ browser }) => {
  const { context, page } = await signedIn(browser, member);
  await page.goto("/account");
  const menu = portalMenu(page);
  await expect(menu.getByRole("link", { name: "Payments", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Certification Sync", exact: true })).toBeVisible();
  await menu.getByRole("link", { name: "Payments", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible();
  // With payments on, the page offers products to pay for and no "opens shortly" notice.
  await expect(page.getByText("Online payment opens shortly")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Printed Certificate Copy" })).toBeVisible();
  await context.close();
});

test("catalog and test price map: every slug is priced, except the gaps named here", async () => {
  const catalogSlugs = CATALOG.map((p) => p.slug);
  const unpriced = catalogSlugs.filter((slug) => !TEST_PRICE_MAP[slug]);
  const orphaned = Object.keys(TEST_PRICE_MAP).filter((slug) => !catalogSlugs.includes(slug));
  expect(unpriced, "catalog products with no test price id").toEqual(KNOWN_UNPRICED);
  expect(orphaned, "price-map slugs that are not in the catalog").toEqual([]);
  expect(new Set(Object.values(TEST_PRICE_MAP)).size, "no two products share a price id").toBe(Object.keys(TEST_PRICE_MAP).length);
  // The stand-in charges the catalog amount for each mapped price (it is how the suite checks amounts).
  const prices = await stub.prices();
  for (const slug of Object.keys(TEST_PRICE_MAP)) {
    const price = prices.find((p) => p.id === TEST_PRICE_MAP[slug]);
    expect(price, `stand-in knows ${slug}`).toBeTruthy();
    expect(price!.unit_amount, `${slug} amount`).toBe(cents(slug));
    expect(Boolean(price!.recurring), `${slug} recurring`).toBe(slug === "annual-credential-fee-approved-ceu-providers");
  }
});

test("every catalog product has a hand-off expectation", () => {
  expect(Object.keys(HANDOFF).sort()).toEqual(CATALOG.map((p) => p.slug).sort());
});

for (const product of CATALOG) {
  test(`store hand-off: ${product.slug}`, async ({ page }) => {
    const expected = HANDOFF[product.slug];
    await page.goto(`/store/${product.slug}`);
    await expect(page.getByRole("heading", { name: product.name, level: 1 })).toBeVisible();
    const link = page.getByRole("link", { name: expected.button, exact: true });
    await expect(link).toBeVisible();
    const href = await link.getAttribute("href");
    expect(href).toBe(`/login?next=${encodeURIComponent(expected.next)}`);
    // Signed out, the destination itself asks for a sign-in and remembers where to return.
    // A "#section" never reaches the server (browsers keep it to themselves), so the remembered
    // address is the page without it; the browser carries the "#section" along on its own.
    const [serverPath, fragment] = expected.next.split("#");
    await page.goto(expected.next);
    await page.waitForURL((url) => url.pathname === "/portal" || url.pathname === "/login");
    expect(new URL(page.url()).searchParams.get("next")).toBe(serverPath);
    expect(new URL(page.url()).hash).toBe(fragment ? `#${fragment}` : "");
  });
}

test("store hand-off, end to end: sign in from the reciprocity fee page and land on the reciprocity form", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/store/icrc-reciprocity-transfer");
  await page.getByRole("link", { name: "Sign In to Continue", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/login");
  const submit = page.getByRole("button", { name: "Sign In" });
  await hydrated(submit);
  await page.getByLabel("Email", { exact: true }).fill(member.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await submit.click();
  await page.waitForURL((url) => url.pathname === "/account/requests");
  // The "#reciprocity" part survived the sign-in, and the page opens on that form, not on Name Change above it.
  expect(new URL(page.url()).hash).toBe("#reciprocity");
  await expect(page.locator("#reciprocity")).toBeInViewport();
  await expect(page.locator("#reciprocity").getByRole("heading", { name: "IC&RC Reciprocity" })).toBeVisible();
  await context.close();
});

test("store hand-off, end to end: sign in from the store page and pay for a printed certificate copy", async ({ browser }) => {
  const buyer = await createAccount("member-handoff");
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/store/printed-certificate-copy");
  await page.getByRole("link", { name: "Sign In to Pay", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/login");
  const submit = page.getByRole("button", { name: "Sign In" });
  await hydrated(submit);
  await page.getByLabel("Email", { exact: true }).fill(buyer.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await submit.click();
  await page.waitForURL((url) => url.pathname === "/account/payments");
  expect(new URL(page.url()).searchParams.get("product")).toBe("printed-certificate-copy");
  // The product arrives opened, with the member's details filled in.
  await expect(page.locator("#payerEmail")).toHaveValue(buyer.email);
  await expect(page.locator("#payerFirstName")).toHaveValue(buyer.firstName);
  await proceedOnPaymentsPage(page, "printed-certificate-copy", { goto: false });
  const session = await expectCheckoutFor(page, [{ slug: "printed-certificate-copy" }]);
  expect(session.mode).toBe("payment");
  expect(session.client_reference_id).toBe(buyer.id);
  expect(session.customer_email).toBe(buyer.email);
  await context.close();
});
