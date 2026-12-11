/**
 * Journey 4 — the holder logs CEU hours with a certificate file. The entry
 * shows as pending and the approved totals do not move until staff approve it
 * (journey 9 does, and re-checks the total).
 */
import { isoDate } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { runData } from "../fixtures/run-data";
import { expect, hydrated, portalMenu, test, type Page } from "../fixtures/test";

/** The big number under a stat tile label, e.g. "16 / 40". */
async function tile(page: Page, label: string): Promise<string> {
  const value = page.getByText(label, { exact: true }).first().locator("xpath=following-sibling::div[1]");
  return (await value.innerText()).trim();
}

test("holder logs CEU hours with a certificate; it is pending and totals are unchanged", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Continuing Education Unit Tracker" }).click();
  await expect(page).toHaveURL(/\/account\/ceus$/);
  await expect(page.getByRole("heading", { name: "Continuing Education Unit Tracker", level: 1 })).toBeVisible();

  // The holder has an active credential, so the tracker shows the renewal target.
  await expect(page.getByRole("progressbar", { name: "Approved CEU hours toward renewal" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Renewal compliance" })).toBeVisible();
  const before = {
    total: await tile(page, "Total Completed"),
    ethics: await tile(page, "Ethics"),
    cultural: await tile(page, "Cultural Diversity"),
    remaining: await tile(page, "Hours Remaining"),
  };
  expect(before.total).toMatch(/^\d+(\.\d+)? \/ \d+$/);
  // Seeded approved hours (SEED-CONTRACT.md): more than zero.
  expect(parseFloat(before.total)).toBeGreaterThan(0);

  const open = page.getByRole("button", { name: "+ Log CEU Hours" });
  await hydrated(open);
  await open.click();
  await expect(page.getByRole("heading", { name: "Log CEU Hours" })).toBeVisible();

  const { ceu } = runData;
  const certificate = pdfFile(`e2e-ceu-certificate-${ceu.course.split(" ").pop()}.pdf`, "E2E CEU certificate of completion");
  await page.getByLabel("Course / Workshop").fill(ceu.course);
  await page.getByLabel("Provider").fill(ceu.provider);
  await page.getByLabel("Hours", { exact: true }).fill(ceu.hours);
  await page.getByLabel("Category").selectOption(ceu.category);
  await page.getByLabel("Completion Date").fill(isoDate(-7));
  await page.getByLabel(/^Certificate \(optional/).setInputFiles(certificate);
  await page.getByRole("button", { name: "Submit", exact: true }).click();

  await expect(
    page.getByRole("status").filter({ hasText: `${ceu.hours} CEU hours for "${ceu.course}" submitted with your certificate.` }),
  ).toBeVisible({ timeout: 30_000 });

  // Listed as pending, with its certificate and the edit/delete controls.
  const row = page.getByRole("row").filter({ hasText: ceu.course });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(ceu.provider);
  await expect(row).toContainText(ceu.category);
  await expect(row.getByRole("cell", { name: "pending", exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "View certificate" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();

  // Only approved hours count: every total is exactly what it was.
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: ceu.course })).toHaveCount(1);
  expect(await tile(page, "Total Completed")).toBe(before.total);
  expect(await tile(page, "Ethics")).toBe(before.ethics);
  expect(await tile(page, "Cultural Diversity")).toBe(before.cultural);
  expect(await tile(page, "Hours Remaining")).toBe(before.remaining);

  // Same on the Renewals page's readiness block.
  await page.goto("/account/renewals");
  await expect(page.getByText(new RegExp(`^${before.total.replace(" / ", " \\/ ")} approved$`)).first()).toBeVisible();
});

test("the CEU form refuses a file type the bucket does not accept", async ({ page }) => {
  await page.goto("/account/ceus");
  const open = page.getByRole("button", { name: "+ Log CEU Hours" });
  await hydrated(open);
  await open.click();
  await page.getByLabel("Course / Workshop").fill("E2E rejected upload");
  await page.getByLabel("Provider").fill("E2E");
  await page.getByLabel("Hours", { exact: true }).fill("1");
  await page.getByLabel("Category").selectOption("General");
  await page.getByLabel("Completion Date").fill(isoDate(-1));
  await page.getByLabel(/^Certificate \(optional/).setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a certificate") });
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "This file type is not accepted. Upload a PDF, JPG, or PNG." })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "E2E rejected upload" })).toHaveCount(0);
});
