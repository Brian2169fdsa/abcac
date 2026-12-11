/**
 * Journey 6 — the exam candidate sees the seeded testing request and its fee
 * state, and files a new exam pre-registration request.
 *
 * With online payment off the request is saved as "Awaiting payment" and the
 * member is shown how to pay by check or money order instead of a Stripe
 * checkout.
 */
import { accounts, seed } from "../fixtures/accounts";
import { PAYMENTS_OFF } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { runData } from "../fixtures/run-data";
import { cardOf, expect, hydrated, PAYMENTS_PAUSED_BODY_SNIPPET, paymentsPausedNotice, portalMenu, test } from "../fixtures/test";

const candidate = accounts.candidate;
const exam = seed.candidate.examCode;

/** One request row in "Your testing requests": the bordered box around its title paragraph ("ADC · In person"). */
function requestRows(page: import("../fixtures/test").Page, title: string) {
  const list = page.getByRole("heading", { name: "Your testing requests" }).locator('xpath=ancestor::div[contains(@class,"rounded-3xl")][1]');
  return list.locator("div.rounded-2xl").filter({ has: page.getByText(title, { exact: true }) });
}

test("candidate sees the testing request and that its fee is still due", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Exam Registration" }).click();
  await expect(page).toHaveURL(/\/account\/testing$/);
  await expect(page.getByRole("heading", { name: "Pre-Register for Your Exam", level: 1 })).toBeVisible();

  const row = requestRows(page, `${exam} · In person`).filter({ hasText: "Awaiting payment" }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText(/Submitted [A-Z][a-z]{2} \d{1,2}, \d{4} · Awaiting payment/);

  test.skip(!PAYMENTS_OFF, "This environment has online payment switched on.");
  // Payments off: the page explains how to pay, and the row links to the amount instead of a checkout.
  await expect(paymentsPausedNotice(page).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Complete payment" })).toHaveCount(0);
  await row.getByRole("link", { name: "Saved — see amount and how to pay" }).click();

  await expect(page).toHaveURL(/\/account\/testing\/checkout\?id=[0-9a-f-]{36}$/);
  await expect(page.getByText("Request saved", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: `${exam} Exam Registration`, level: 1 })).toBeVisible();
  // The seeded request is the in-person exam with CAC certification processing: $375 in the fee catalog.
  await expect(page.getByText("In-person exam plus CAC certification processing.", { exact: true })).toBeVisible();
  await expect(page.getByText("$375", { exact: true })).toBeVisible();
  await expect(page.getByText(/fee for this request could not be looked up/)).toHaveCount(0);
  const notice = paymentsPausedNotice(page);
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
  await expect(page.getByRole("button", { name: /pay/i })).toHaveCount(0);
  await page.getByRole("link", { name: /Back to Exam Registration/ }).click();
  await expect(page).toHaveURL(/\/account\/testing$/);
});

test("candidate files a new exam registration request", async ({ page }) => {
  await page.goto("/account/testing?mode=remote");
  await expect(page.getByRole("heading", { name: "New pre-registration request" })).toBeVisible();
  const submit = page.getByRole("button", { name: PAYMENTS_OFF ? "Save Exam Request" : "Save & Continue to Payment" });
  await hydrated(submit);

  const remoteBefore = await requestRows(page, `${exam} · Remote proctored`).count();

  // Purchaser details are pre-filled from the profile; set them all so the test does not depend on that.
  await page.getByLabel("First name", { exact: true }).fill(candidate.firstName);
  await page.getByLabel("Last name", { exact: true }).fill(candidate.lastName);
  await page.getByLabel("Email", { exact: true }).fill(candidate.email);
  await page.getByLabel("Phone", { exact: true }).fill("602-555-0106");
  await page.getByLabel("Date of birth", { exact: true }).fill("1990-01-15");
  await page.getByLabel("Address matching your ID").fill("106 E2E Exam Way, Phoenix, AZ 85001");
  await page.getByLabel("IC&RC exam").selectOption(exam);
  await page.getByLabel("AZBBHE authorization").selectOption("yes");

  // ?mode=remote preselects the remote-proctored exam.
  const remote = page.getByRole("radio", { name: /Remote-proctored exam/ });
  await expect(remote).toBeChecked();
  await expect(page.getByRole("radio", { name: /In-person exam/ })).not.toBeChecked();

  await page.getByLabel(/^Supporting documents/).setInputFiles(pdfFile(`e2e-exam-authorization-${runData.examLocation.split(" ").pop()}.pdf`, "E2E exam authorization letter"));
  await submit.click();

  if (!PAYMENTS_OFF) {
    await page.waitForURL(/checkout\.stripe\.com|\/account\/testing/, { timeout: 60_000 });
    return;
  }
  await expect(page).toHaveURL(/\/account\/testing\?saved=1$/, { timeout: 60_000 });
  await expect(page.getByRole("status").filter({ hasText: "Your exam request is saved." })).toBeVisible();
  await expect(page.getByText("It is listed below and ABCAC staff can already see it.")).toBeVisible();
  await expect(paymentsPausedNotice(page).first()).toBeVisible();

  const rows = requestRows(page, `${exam} · Remote proctored`);
  // The list shows the ten most recent requests, so the count stops growing after many runs.
  expect(await rows.count()).toBeGreaterThanOrEqual(Math.min(remoteBefore + 1, 10));
  const newest = rows.first();
  await expect(newest).toContainText(/Submitted [A-Z][a-z]{2} \d{1,2}, \d{4} · Awaiting payment/);
  await expect(newest).toContainText(/e2e-exam-authorization-.*\.pdf/);
  await expect(newest.getByRole("link", { name: "Saved — see amount and how to pay" })).toBeVisible();
});

test("an in-person request needs a preferred testing area", async ({ page }) => {
  await page.goto("/account/testing?mode=in_person");
  const submit = page.getByRole("button", { name: PAYMENTS_OFF ? "Save Exam Request" : "Save & Continue to Payment" });
  await hydrated(submit);
  await expect(page.getByRole("radio", { name: /In-person exam/ })).toBeChecked();
  const area = page.getByLabel("Preferred testing city or area");
  await expect(area).toBeVisible();
  // The field is required: the browser blocks the submit and the page does not navigate.
  await page.getByLabel("IC&RC exam").selectOption(exam);
  await page.getByLabel("AZBBHE authorization").selectOption("no");
  await area.fill("");
  await submit.click();
  await expect(page).toHaveURL(/\/account\/testing\?mode=in_person$/);
  await expect(page.getByRole("status").filter({ hasText: "Your exam request is saved." })).toHaveCount(0);
});
