/**
 * Journey 7 — the holder files the three member requests: a legal name change
 * (with a supporting document), a verification of certification, and an IC&RC
 * reciprocity transfer out of Arizona (whose fee stays unpaid while online
 * payment is off). Each must appear in its history list as pending.
 *
 * Journey 9 (staff) decides all three.
 */
import { seed } from "../fixtures/accounts";
import { PAYMENTS_OFF } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { runData } from "../fixtures/run-data";
import { expect, hydrated, optionValueByText, PAYMENTS_PAUSED_BODY_SNIPPET, paymentsPausedNotice, portalMenu, test } from "../fixtures/test";

const { nameChange, verification, reciprocity } = runData;

test("the Requests page is reachable from the menu", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: /Name Change/ }).first().click();
  await expect(page).toHaveURL(/\/account\/requests#name-change$/);
  await expect(page.getByRole("heading", { name: "Requests", level: 1 })).toBeVisible();
  for (const id of ["name-change", "verification", "reciprocity"]) await expect(page.locator(`#${id}`)).toBeVisible();
});

test("name change request with a supporting document", async ({ page }) => {
  await page.goto("/account/requests");
  const section = page.locator("#name-change");
  const submit = section.getByRole("button", { name: "Submit Request" });
  await hydrated(submit);

  await section.getByLabel("New legal name *").fill(nameChange.newName);
  await section.getByLabel("Reason *").selectOption("Marriage");
  await section.getByLabel(/^Supporting ID \/ document/).setInputFiles(pdfFile(`e2e-name-change-${nameChange.newName.split(" ").pop()}.pdf`, "E2E marriage certificate"));
  await submit.click();

  await expect(section.getByText("Name change request submitted and your supporting document was uploaded. Review takes 5–7 business days.")).toBeVisible({ timeout: 30_000 });

  await page.reload();
  const row = page.locator("#name-change").getByRole("listitem").filter({ hasText: `→ ${nameChange.newName}` });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("pending", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "View ID" })).toBeVisible();
});

test("verification of certification request", async ({ page }) => {
  await page.goto("/account/requests#verification");
  const section = page.locator("#verification");
  const submit = section.getByRole("button", { name: "Submit Request" });
  await hydrated(submit);

  const certSelect = section.getByLabel(/Certification to verify/);
  await certSelect.selectOption(await optionValueByText(certSelect, seed.holder.certNumber));
  await section.getByLabel("Purpose *").fill(verification.purpose);
  await section.getByLabel("Recipient name *").fill(verification.recipient);
  await section.getByLabel("Recipient email").fill(`recipient-${verification.recipient.split(" ").pop()}@test.local`);
  await section.getByLabel("Notes").fill("Filed by the end-to-end suite.");
  await submit.click();

  await expect(section.getByText("Verification request submitted successfully.")).toBeVisible({ timeout: 30_000 });

  await page.reload();
  const row = page.locator("#verification").getByRole("listitem").filter({ hasText: `${verification.purpose} → ${verification.recipient}` });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("pending", { exact: true })).toBeVisible();
});

test("reciprocity out of Arizona is filed with its fee unpaid", async ({ page }) => {
  await page.goto("/account/requests#reciprocity");
  const section = page.locator("#reciprocity");
  const direction = section.getByLabel("Direction *");
  await hydrated(direction);
  await direction.selectOption("out_of_az");

  if (PAYMENTS_OFF) {
    // The fee is announced, with how to pay it, before submitting — and no "Submit & Pay".
    await expect(section.getByText(/IC&RC transfer fee/).first()).toBeVisible();
    await expect(paymentsPausedNotice(section)).toBeVisible();
    await expect(section.getByRole("button", { name: /Submit & Pay/ })).toHaveCount(0);
  }

  await section.getByLabel("Credential", { exact: true }).fill(reciprocity.credential);
  await section.getByLabel(/Destination board \(where/).fill(reciprocity.destination);
  await section.getByLabel("Destination board email *").fill(reciprocity.boardEmail);
  await section.getByLabel("Reason / notes").fill("Relocating — filed by the end-to-end suite.");
  await section.getByRole("button", { name: PAYMENTS_OFF ? "Submit Transfer Request" : /Submit & Pay/ }).click();

  if (!PAYMENTS_OFF) {
    await page.waitForURL(/checkout\.stripe\.com|\/account\/requests/, { timeout: 60_000 });
    return;
  }
  await expect(section.getByText(/Your outbound IC&RC reciprocity request was submitted\. The .*IC&RC transfer fee is still due\./)).toBeVisible({ timeout: 30_000 });
  const notice = paymentsPausedNotice(section).first();
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
  expect(page.url()).not.toContain("stripe");

  await page.reload();
  const row = page.locator("#reciprocity").getByRole("listitem").filter({ hasText: reciprocity.destination });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`OUT of AZ: ${reciprocity.credential} → ${reciprocity.destination} · fee unpaid`);
  await expect(row.getByText("pending", { exact: true })).toBeVisible();
});

test("the outbound transfer needs the destination board's email", async ({ page }) => {
  await page.goto("/account/requests#reciprocity");
  const section = page.locator("#reciprocity");
  const email = section.getByLabel("Destination board email *");
  await hydrated(email);
  await expect(email).toHaveAttribute("required", "");
  // Into Arizona: no fee, and the board email becomes optional.
  await section.getByLabel("Direction *").selectOption("into_az");
  await expect(section.getByLabel("Origin board email")).not.toHaveAttribute("required", "");
  await expect(section.getByRole("button", { name: "Submit Inbound Notice" })).toBeVisible();
  await expect(paymentsPausedNotice(section)).toHaveCount(0);
});
