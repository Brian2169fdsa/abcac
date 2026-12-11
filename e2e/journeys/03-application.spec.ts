/**
 * Journey 3 — an applicant starts and submits an initial certification
 * application (paper-upload route, with a generated PDF) and sees it listed.
 *
 * Journey 9 (staff) reviews the application this creates.
 */
import { PAYMENTS_OFF } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { runData } from "../fixtures/run-data";
import { cardOf, expect, hydrated, paymentsPausedNotice, portalMenu, submitPaperPacket, test } from "../fixtures/test";

test.describe.configure({ mode: "serial" });

test("applicant has no credential yet", async ({ page }) => {
  await page.goto("/account/certifications");
  await expect(page.getByRole("heading", { name: "Certificate & Wallet Card", level: 1 })).toBeVisible();
  await expect(page.getByText("No certifications issued yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Certificate PDF" })).toHaveCount(0);
});

test("applicant starts, uploads a packet, submits, and sees the application listed", async ({ page }) => {
  // Left menu → Certification → Initial Certification → pick the credential.
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Certification", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/certification$/);
  await expect(page.getByRole("heading", { name: "Certification", level: 1 })).toBeVisible();

  const initial = page.getByRole("button", { name: /^Initial Certification/ });
  await hydrated(initial);
  await initial.click();
  await expect(initial).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Which certification are you applying for?" })).toBeVisible();
  const start = page.getByRole("button", { name: /Start Application/ });
  await expect(start).toBeDisabled();
  await page.getByLabel("Credential").selectOption("initial:cac");
  await start.click();
  await expect(page).toHaveURL(/\/account\/forms\?workflow=initial%3Acac$/);
  await expect(page.getByRole("heading", { name: "CAC Initial Certification", level: 1 })).toBeVisible();

  // A decided packet from an earlier run offers "Start a new application".
  const startNew = page.getByRole("link", { name: "Start a new application" });
  if (await startNew.isVisible()) {
    await startNew.click();
    await expect(page).toHaveURL(/new=1/);
  }

  // A fresh packet opens on the digital route: both required forms are listed
  // and submit stays blocked until each one is confirmed.
  const submit = page.getByRole("button", { name: "Submit complete packet" });
  if ((await submit.isVisible()) && (await page.getByText(/of 2 confirmed/).isVisible())) {
    await expect(page.getByText("0 of 2 confirmed")).toBeVisible();
    await expect(submit).toBeDisabled();
  }

  const result = await submitPaperPacket(page, pdfFile(runData.applicationPacketFile, "E2E initial certification paper packet"));
  if (!result.created) {
    test.info().annotations.push({ type: "note", description: "An initial CAC packet from an earlier run is still awaiting a decision; it was reused instead of filing a duplicate." });
  }

  // Payments are off: the fee step is the offline-payment notice, not a pay link.
  if (PAYMENTS_OFF) {
    await expect(paymentsPausedNotice(page)).toBeVisible();
    await expect(page.getByText("Final step: pay your fee")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Application \+ in-person exam fee/ })).toHaveCount(0);
  }

  // The packet is now read-only.
  await page.reload();
  // Just filed: "Submitted — locked". (A packet reused from an earlier run may already be in review.)
  await expect(page.getByRole("heading", { name: result.created ? "Submitted — locked for ABCAC review" : /Submitted — locked for ABCAC review|ABCAC is reviewing your packet/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit complete packet" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save draft" })).toHaveCount(0);

  // Application Status lists it with the right status.
  await page.getByRole("link", { name: "Application Status" }).first().click();
  await expect(page).toHaveURL(/\/account\/applications$/);
  await expect(page.getByRole("heading", { name: "Application Status", level: 1 })).toBeVisible();
  const card = cardOf(page.getByRole("heading", { name: "Initial — CAC", exact: true }).first());
  await expect(card).toBeVisible();
  await expect(card.getByText(/^Submitted [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeVisible();
  await expect(card.getByRole("link", { name: "View packet" })).toBeVisible();
  if (result.created) {
    // Status pill: "Submitted" (exactly; the timeline also has a "Submitted" step label).
    await expect(card.getByText("Submitted", { exact: true }).first()).toBeVisible();
    await expect(card.getByText("Not recorded")).toBeVisible();
    if (PAYMENTS_OFF) await expect(paymentsPausedNotice(card)).toBeVisible();
  }
  await expect(card.getByRole("link", { name: /Application \+ in-person exam/ })).toHaveCount(0);

  // The uploaded packet is also on file under Document Upload.
  if (result.created) {
    await page.goto("/account/documents");
    await expect(page.getByText(runData.applicationPacketFile).first()).toBeVisible();
    // It is the packet of a submitted (locked) application: it cannot be renamed or deleted here,
    // even though staff have not reviewed the document itself yet.
    const packet = page.getByRole("listitem").filter({ hasText: runData.applicationPacketFile }).first();
    await expect(packet.getByText(/Part of an application packet you submitted/)).toBeVisible();
    await expect(packet.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(packet.getByRole("button", { name: "Delete" })).toHaveCount(0);
  }
});

test("a second packet for the same credential cannot be filed while one is in flight", async ({ page }) => {
  await page.goto("/account/forms?workflow=initial%3Acac&new=1");
  await expect(page.getByRole("heading", { name: "Choose how you want to complete your packet" })).toBeVisible();
  // ?new=1 is ignored: the in-flight packet is shown, locked.
  await expect(page.getByRole("button", { name: "Submit complete packet" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Start a new application" })).toHaveCount(0);
});
