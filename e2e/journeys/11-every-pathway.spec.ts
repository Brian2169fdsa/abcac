/**
 * Journey 11 — the pathways journeys 3, 5 and 7 do not file themselves.
 *
 *   - Every other application packet (the six remaining initial credentials, PR-A, the four
 *     remaining recertification packets, the CEU workshop endorsement, testing accommodations and
 *     the board application) is opened by its own address, filed by paper upload and found on
 *     Application Status. Journey 3 files initial CAC and journey 5 the counselor recertification.
 *   - With online payment off, the three fees that have no packet of their own (printed certificate
 *     copy, CEU provider annual fee, certification sync) say how to pay and offer no card button;
 *     the sync request itself is filed and reaches staff.
 *   - A reciprocity notice INTO Arizona is filed (journey 7 files the transfer out), carries no
 *     fee, and reaches the staff Requests page.
 *
 * Uses the expired member for the packets so the applicant's and holder's own journeys (and what
 * staff review in journey 9) are left alone.
 */
import { accounts } from "../fixtures/accounts";
import { authStatePath, PAYMENTS_OFF, unique } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { RUN_ID } from "../fixtures/env";
import { expect, hydrated, paymentsPausedNotice, PAYMENTS_PAUSED_BODY_SNIPPET, submitPaperPacket, test } from "../fixtures/test";
// Local-stack helpers (service-role client for 127.0.0.1 only; they refuse any other address).
import { createAccount, deleteAccounts, insertCertification, signedIn, type TestAccount } from "../payments/fixtures";

/** key → page title (src/lib/form-library.ts FORM_WORKFLOWS) and whether a fee is due at the end (WORKFLOW_FEES). */
const PACKETS: Array<{ key: string; title: string; fee: boolean }> = [
  { key: "initial:cadac", title: "CADAC Initial Certification", fee: true },
  { key: "initial:aadc", title: "AADC Initial Certification", fee: true },
  { key: "initial:cprs", title: "CPRS Initial Certification", fee: true },
  { key: "initial:ccs", title: "CCS Initial Certification", fee: true },
  { key: "initial:ccjp", title: "CCJP Initial Certification", fee: true },
  { key: "initial:cps", title: "CPS Initial Certification", fee: true },
  { key: "initial:pra", title: "PRA Initial Certification", fee: true },
  { key: "renewal:cps", title: "Certified Prevention Specialist Recertification", fee: true },
  { key: "renewal:ccs", title: "Certified Clinical Supervisor Recertification", fee: true },
  { key: "renewal:ccjp", title: "Certified Criminal Justice Addictions Professional Recertification", fee: true },
  { key: "renewal:cprs", title: "Certified Peer Recovery Specialist Recertification", fee: true },
  { key: "ceu:workshop", title: "CEU Workshop Endorsement Application", fee: true },
  { key: "testing:accommodations", title: "Testing Special Accommodations Request", fee: false },
  { key: "board:member", title: "ABCAC Board Member Application", fee: false },
];

test.describe("every other application packet", () => {
  test.use({ storageState: authStatePath("expired") });

  for (const packet of PACKETS) {
    test(`${packet.key}: filed by paper upload and listed on Application Status`, async ({ page }) => {
      const address = `/account/forms?workflow=${encodeURIComponent(packet.key)}`;
      await page.goto(address);
      await expect(page.getByRole("heading", { name: packet.title, level: 1 })).toBeVisible();

      const fileName = `e2e-${packet.key.replace(":", "-")}-${RUN_ID}.pdf`;
      const result = await submitPaperPacket(page, pdfFile(fileName, `E2E paper packet for ${packet.key}`));
      if (!result.created) {
        test.info().annotations.push({ type: "note", description: `A ${packet.key} packet from an earlier run is still awaiting a decision; it was reused. Reseed to file a new one.` });
      }

      if (PAYMENTS_OFF) {
        // Payments are off: a packet with a fee says how to pay it; nothing offers a card payment.
        if (packet.fee) await expect(paymentsPausedNotice(page).first()).toBeVisible();
        else await expect(paymentsPausedNotice(page)).toHaveCount(0);
        await expect(page.getByText("Final step: pay your fee")).toHaveCount(0);
        await expect(page.locator('a[href^="/account/payments?product="]')).toHaveCount(0);
      }

      // Read-only after submitting.
      await page.reload();
      await expect(page.getByRole("heading", { name: /Submitted — locked for ABCAC review|ABCAC is reviewing your packet/ })).toBeVisible();
      await expect(page.getByRole("button", { name: "Submit complete packet" })).toHaveCount(0);

      // Application Status lists it, with a link back to this packet.
      await page.goto("/account/applications");
      await expect(page.getByRole("heading", { name: "Application Status", level: 1 })).toBeVisible();
      const view = page.locator(`a[href^="/account/forms?workflow=${encodeURIComponent(packet.key)}&application="]`);
      await expect(view).toHaveCount(1);
      await expect(view).toHaveText("View packet");

      // The uploaded packet is on file under Documents.
      if (result.created) {
        await page.goto("/account/documents");
        await expect(page.getByText(fileName).first()).toBeVisible();
      }
    });
  }
});

test.describe("reciprocity into Arizona", () => {
  test.use({ storageState: authStatePath("holder") });
  const origin = unique("Origin Board");

  test("the inbound notice is filed with no fee and reaches staff", async ({ page, browser }) => {
    await page.goto("/account/requests#reciprocity");
    const section = page.locator("#reciprocity");
    const direction = section.getByLabel("Direction *");
    await hydrated(direction);
    await direction.selectOption("into_az");
    await expect(section.getByText("Inbound transfers carry no fee. ABCAC will review your notice and follow up.")).toBeVisible();
    await expect(paymentsPausedNotice(section)).toHaveCount(0);
    await section.getByLabel("Credential", { exact: true }).fill("ADC");
    await section.getByLabel(/Origin board \(where/).fill(origin);
    await section.getByLabel("Reason / notes").fill("Moving to Arizona — filed by the end-to-end suite.");
    await section.getByRole("button", { name: "Submit Inbound Notice" }).click();
    await expect(section.getByText("Inbound IC&RC reciprocity notice received. ABCAC has your request on file and will contact you within 5 business days. No fee is due for transfers into Arizona.")).toBeVisible({ timeout: 30_000 });
    expect(page.url()).not.toContain("stripe");

    await page.reload();
    const row = page.locator("#reciprocity").getByRole("listitem").filter({ hasText: origin });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("INTO AZ");
    // No fee wording on an inbound notice.
    await expect(row).not.toContainText("fee ");
    await expect(row.getByText("pending", { exact: true })).toBeVisible();

    // Staff see it among the reciprocity requests, with no payment to record.
    const staff = await browser.newContext({ storageState: authStatePath("staff") });
    const admin = await staff.newPage();
    await admin.goto("/admin/requests");
    const adminRow = admin.getByRole("row").filter({ hasText: origin });
    await expect(adminRow).toHaveCount(1);
    await expect(adminRow).toContainText(accounts.holder.fullName);
    await expect(adminRow).toContainText(/into az/i);
    await expect(adminRow.getByRole("button", { name: "Record offline payment" })).toHaveCount(0);
    await staff.close();
  });
});

test.describe("payments off: fees with no packet of their own", () => {
  test.skip(!PAYMENTS_OFF, "This build has online payment on; e2e/payments covers these fees there.");
  test.describe.configure({ mode: "serial" });
  // A member with two active credentials about seven months apart (certification sync needs two).
  let member: TestAccount;
  test.beforeAll(async () => {
    member = await createAccount("pathways");
    await insertCertification(member, "CAC", `E2E-${RUN_ID}-S1`, 120);
    await insertCertification(member, "CADAC", `E2E-${RUN_ID}-S2`, 335);
  });
  test.afterAll(async () => {
    if (member) await deleteAccounts([member.id]);
  });

  const noCardButton = async (page: import("playwright/test").Page) => {
    await expect(page.getByRole("button", { name: /Pay \$|Pay Now|Checkout|Submit and pay|securely/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Pay \$|Pay Now|Checkout/i })).toHaveCount(0);
  };

  test("printed certificate copy: Certificate & Wallet Card says how to order one", async ({ browser }) => {
    const { context, page } = await signedIn(browser, member);
    await page.goto("/account/certifications");
    await expect(page.getByRole("heading", { name: "Need a printed certificate?" })).toBeVisible();
    // No price on the button while online payment is off.
    await expect(page.getByRole("link", { name: /Order a printed copy/ })).toHaveCount(0);
    await page.getByRole("link", { name: "How to order a printed copy", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/account/payments");
    await expect(page.getByText("Printed Certificate Copy — $25.00")).toBeVisible();
    await expect(page.getByText(/Nothing has been submitted for this yet\. To order it now, send the check or money order described below/)).toBeVisible();
    await expect(paymentsPausedNotice(page).first()).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
    await noCardButton(page);
    await context.close();
  });

  test("CEU provider annual fee: the Payments page says how to pay it", async ({ browser }) => {
    const { context, page } = await signedIn(browser, member);
    await page.goto("/account/payments?product=annual-credential-fee-approved-ceu-providers");
    await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible();
    await expect(page.getByText(/^Annual Credential Fee.* — \$500\.00 \/yr$/)).toBeVisible();
    await expect(paymentsPausedNotice(page).first()).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
    await noCardButton(page);
    await context.close();
  });

  test("certification sync: the request is filed, says how to pay, and reaches staff", async ({ browser }) => {
    const { context, page } = await signedIn(browser, member);
    await page.goto("/account/certification-sync");
    const submit = page.getByRole("button", { name: /^Submit (request|and pay)/ });
    await hydrated(submit);
    for (const box of await page.locator('label:has-text("Expires") input[type="checkbox"]').all()) await box.check();
    const feeText = await page.getByText("One-time synchronization fee").locator("xpath=following-sibling::span[1]").innerText();
    expect(feeText).toMatch(/^\$\d+\.00$/);
    // $15 per month moved; the two credentials are about seven months apart.
    const months = Number(feeText.slice(1)) / 15;
    expect(months).toBeGreaterThanOrEqual(6);
    expect(months).toBeLessThanOrEqual(8);
    await page.getByText("I request that ABCAC synchronize the selected credentials").click();
    await page.getByLabel(/Electronic signature/).fill(member.fullName);
    // No amount on the button while online payment is off (it reads "Submit and pay $…" when it is on).
    await expect(submit).toHaveText("Submit request");
    await submit.click();
    await expect(page.getByText("Request submitted. It is saved and visible to ABCAC — see the payment note below for how to pay.")).toBeVisible({ timeout: 30_000 });
    await expect(paymentsPausedNotice(page).first()).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
    expect(page.url()).not.toContain("stripe");
    await noCardButton(page);

    // Application Status lists the sync request, with how to pay and no card button.
    await page.goto("/account/applications");
    const view = page.getByRole("link", { name: "View sync request" });
    await expect(view).toHaveCount(1);
    await noCardButton(page);
    // The card links back to the request, which is where the how-to-pay note is.
    await view.click();
    await page.waitForURL((url) => url.pathname === "/account/certification-sync");
    await expect(paymentsPausedNotice(page).first()).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
    await noCardButton(page);
    await context.close();

    // Staff see the request under Applications.
    const staff = await browser.newContext({ storageState: authStatePath("staff") });
    const admin = await staff.newPage();
    await admin.goto("/admin/applications");
    await expect(admin.getByText(member.fullName).first()).toBeVisible();
    await staff.close();
  });
});
