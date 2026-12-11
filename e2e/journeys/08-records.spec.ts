/**
 * Journey 8 — the holder's records: messages (read one, send one), the invoice
 * list, the certificate and wallet-card PDFs, and the "Download my data"
 * export. Also: a member whose credential has expired is not offered the
 * certificate downloads.
 */
import { accounts, seed } from "../fixtures/accounts";
import { authStatePath, BASE_URL } from "../fixtures/env";
import { runData } from "../fixtures/run-data";
import { expect, hydrated, portalMenu, test, type Page } from "../fixtures/test";

const holder = accounts.holder;
const { memberMessage } = runData;

/** The <li> for the seeded credential on Certificate & Wallet Card. */
function credentialItem(page: Page, certNumber: string) {
  return page.getByRole("listitem").filter({ hasText: certNumber }).filter({ has: page.getByText("Downloads", { exact: true }) });
}

test("holder reads a message from ABCAC and sends one back", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Messages", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/messages$/);
  await expect(page.getByRole("heading", { name: "Messages", level: 1 })).toBeVisible();

  // The seeded staff message is listed (the list loads client-side).
  const seeded = page.getByRole("button").filter({ hasText: seed.holder.messageSubject }).first();
  await expect(seeded).toBeVisible({ timeout: 30_000 });
  await expect(seeded).not.toContainText("You → ABCAC");
  await seeded.click();

  // Send a new message.
  const send = page.getByRole("button", { name: "Send Message" });
  await hydrated(send);
  await page.getByLabel("Subject *").fill(memberMessage.subject);
  await page.getByLabel("Message", { exact: true }).fill(memberMessage.body);
  await send.click();
  await expect(page.getByText("Message sent to ABCAC.")).toBeVisible({ timeout: 30_000 });

  const mine = page.getByRole("button").filter({ hasText: memberMessage.subject });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText("You → ABCAC");
  await mine.click();
  await expect(page.getByText(memberMessage.body, { exact: true })).toBeVisible();

  // Still there after a reload.
  await page.reload();
  await expect(page.getByRole("button").filter({ hasText: memberMessage.subject })).toHaveCount(1, { timeout: 30_000 });
});

test("holder sees the invoice list with the amount due", async ({ page }) => {
  await page.goto("/account/invoices");
  await expect(page.getByRole("heading", { name: "Invoices & Receipts", level: 1 })).toBeVisible();
  await expect(page.getByText("Amount due", { exact: true })).toBeVisible();
  await expect(page.getByText("Total paid", { exact: true })).toBeVisible();
  for (const column of ["Invoice #", "Description", "Date", "Amount", "Status", "Action"]) {
    await expect(page.getByRole("columnheader", { name: column, exact: true }).first()).toBeVisible();
  }
  const invoice = page.getByRole("row").filter({ hasText: seed.holder.invoiceNumber });
  await expect(invoice).toHaveCount(1);
  await expect(invoice).toContainText(seed.holder.invoiceDescription);
  await expect(invoice).toContainText("$150.00");
  await expect(invoice.getByText("Unpaid", { exact: true })).toBeVisible();
});

test("holder downloads the certificate and wallet card as PDFs", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Certificate & Wallet Card" }).click();
  await expect(page).toHaveURL(/\/account\/certifications$/);
  await expect(page.getByRole("heading", { name: "Certificate & Wallet Card", level: 1 })).toBeVisible();

  const item = credentialItem(page, seed.holder.certNumber);
  await expect(item).toHaveCount(1);
  await expect(item.getByRole("heading", { name: seed.holder.certType, exact: true })).toBeVisible();
  await expect(item.getByRole("link", { name: "public verification page" })).toHaveAttribute("href", new RegExp(`^/verify\\?.*${encodeURIComponent(seed.holder.certNumber)}`));

  for (const [button, kind, fileName] of [
    ["Certificate PDF", "certificate", /^ABCAC-Certificate-.+\.pdf$/],
    ["Wallet Card PDF", "wallet", /^ABCAC-Wallet-Card-.+\.pdf$/],
  ] as const) {
    const trigger = item.getByRole("button", { name: button });
    await hydrated(trigger);
    // The page fetches the PDF and then saves it as a blob, so there is both a response and a download.
    const [response, download] = await Promise.all([
      page.waitForResponse((res) => res.url().includes("/api/account/certificate/") && res.url().includes(`kind=${kind}`)),
      page.waitForEvent("download"),
      trigger.click(),
    ]);
    expect(response.status(), `${button} response`).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/pdf");
    expect(download.suggestedFilename()).toMatch(fileName);
    await expect(trigger).toBeEnabled();
  }

  // The same endpoint, read directly: a real PDF, not an HTML error page.
  const certLink = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name).find((name) => name.includes("/api/account/certificate/")) ?? "");
  expect(certLink).not.toBe("");
  const direct = await page.request.get(certLink);
  expect(direct.status()).toBe(200);
  expect(direct.headers()["content-type"]).toContain("application/pdf");
  expect((await direct.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("holder downloads the data export", async ({ page }) => {
  await page.goto("/account/profile");
  const link = page.getByRole("link", { name: "Download my data (JSON)" });
  await expect(link).toHaveAttribute("href", "/account/export");
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^abcac-my-data-\d{4}-\d{2}-\d{2}\.json$/);

  const response = await page.request.get("/account/export");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(response.headers()["content-disposition"]).toMatch(/attachment; filename="abcac-my-data-\d{4}-\d{2}-\d{2}\.json"/);
  const text = await response.text();
  expect(() => JSON.parse(text)).not.toThrow();
  // It is this member's data.
  expect(text).toContain(holder.email);
  expect(text).toContain(seed.holder.certNumber);
  // And nobody else's.
  for (const other of [accounts.applicant, accounts.candidate, accounts.staff]) expect(text).not.toContain(other.email);
});

test("an expired credential is not offered the certificate downloads", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authStatePath("expired") });
  const page = await context.newPage();
  try {
    await page.goto("/account/certifications");
    await expect(page.getByRole("heading", { name: "Certificate & Wallet Card", level: 1 })).toBeVisible();
    const item = page.getByRole("listitem").filter({ hasText: "E2E-CAC-0002" }).filter({ has: page.getByText("Downloads", { exact: true }) });
    await expect(item.getByText("Expired", { exact: true })).toBeVisible();
    await expect(item.getByText("Downloads are available for active credentials.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Certificate PDF" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Wallet Card PDF" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "public verification page" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("the applicant has no certificate to download", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authStatePath("applicant") });
  const page = await context.newPage();
  try {
    await page.goto("/account/certifications");
    await expect(page.getByText(/No certifications issued yet\./)).toBeVisible();
    await expect(page.getByRole("button", { name: "Certificate PDF" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
