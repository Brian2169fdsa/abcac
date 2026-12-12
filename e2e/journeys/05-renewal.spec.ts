/**
 * Journey 5 — the holder checks renewal readiness, starts the recertification
 * packet and reaches the pay hand-off, which in this environment (online
 * payment switched off) is the "pay by check or money order" notice instead of
 * a Stripe button.
 *
 * Journey 9 (staff) records the fee offline and approves the renewal.
 */
import { accounts, seed } from "../fixtures/accounts";
import { PAYMENTS_OFF } from "../fixtures/env";
import { pdfFile } from "../fixtures/files";
import { runData } from "../fixtures/run-data";
import { cardOf, expect, hydrated, PAYMENTS_PAUSED_BODY_SNIPPET, paymentsPausedNotice, portalMenu, submitPaperPacket, test } from "../fixtures/test";

const holder = seed.holder;

test("holder sees renewal readiness for the active credential", async ({ page }) => {
  await page.goto("/account");
  // Home shows the active credential.
  await expect(page.getByRole("heading", { name: `Welcome back, ${accounts.holder.firstName}` })).toBeVisible();

  await portalMenu(page).getByRole("link", { name: "Renewals", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/renewals$/);
  await expect(page.getByRole("heading", { name: "Renewals", level: 1 })).toBeVisible();

  // CEU readiness, per credential.
  await expect(page.getByRole("heading", { name: "CEU readiness for renewal" })).toBeVisible();
  const readiness = page.getByRole("listitem").filter({ hasText: `#${holder.certNumber}` }).first();
  await expect(readiness).toContainText(holder.certType);
  await expect(readiness).toContainText(/Expires [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  // Seeded with fewer approved hours than the 40 the CADAC cycle needs.
  await expect(readiness.getByText("Not yet compliant", { exact: true })).toBeVisible();
  await expect(readiness.getByText("Compliant", { exact: true })).toHaveCount(0);
  await expect(readiness).toContainText(/\d+(\.\d+)? \/ 40 approved/);

  // Active certifications table: number, days left, and the renewal action.
  await expect(page.getByRole("heading", { name: "Active certifications" })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: holder.certNumber });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(holder.certType);
  // Seeded to expire in about 60 days (SEED-CONTRACT.md: 1–199), so it shows a day count, not "Expired" / "In grace".
  const daysLeft = (await row.getByRole("cell").nth(3).innerText()).trim();
  expect(daysLeft).toMatch(/^\d+d$/);
  expect(parseInt(daysLeft, 10)).toBeGreaterThanOrEqual(1);
  expect(parseInt(daysLeft, 10)).toBeLessThan(200);
  // One action per credential: it opens the certification hub on Recertification with this credential chosen.
  await expect(row.getByRole("link")).toHaveCount(1);
  await expect(row.getByRole("link", { name: "Start Renewal" })).toHaveAttribute(
    "href",
    `/account/certification?path=renewal&credential=${encodeURIComponent(holder.certType)}`,
  );
});

test("holder starts the renewal and reaches the payments-off hand-off", async ({ page }) => {
  await page.goto("/account/renewals");
  await page.getByRole("row").filter({ hasText: holder.certNumber }).getByRole("link", { name: "Start Renewal" }).click();
  await expect(page).toHaveURL(/\/account\/certification\?path=renewal&credential=/);

  // Recertification is already chosen, and so is the packet for the holder's credential.
  const recert = page.getByRole("button", { name: /^Recertification/ });
  await hydrated(recert);
  await expect(recert).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Which credential are you renewing?" })).toBeVisible();
  await expect(page.getByLabel("Credential")).toHaveValue("renewal:counselor");
  await expect(page.getByText(/Your \$150 renewal payment becomes available after you submit the recertification packet/)).toBeVisible();
  await page.getByLabel("Credential").selectOption("renewal:counselor");
  await page.getByRole("button", { name: /Start Recertification/ }).click();
  await expect(page).toHaveURL(/\/account\/forms\?workflow=renewal%3Acounselor$/);
  await expect(page.getByRole("heading", { name: "CAC / CADAC / AADC Recertification", level: 1 })).toBeVisible();

  // A decided packet from an earlier run offers "Start a new recertification".
  const startNew = page.getByRole("link", { name: "Start a new recertification" });
  if (await startNew.isVisible()) {
    await startNew.click();
    await expect(page).toHaveURL(/new=1/);
  }

  const result = await submitPaperPacket(page, pdfFile(runData.renewalPacketFile, "E2E recertification paper packet"));
  if (!result.created) {
    test.info().annotations.push({ type: "note", description: "A recertification packet from an earlier run is still awaiting a decision; it was reused." });
  }

  // The pay hand-off. Payments off: the notice, and no fee link into /account/payments.
  if (PAYMENTS_OFF) {
    const notice = paymentsPausedNotice(page);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(PAYMENTS_PAUSED_BODY_SNIPPET);
    await expect(notice).toContainText("PO Box 83165, Phoenix, AZ 85071");
    await expect(notice).toContainText("ABCAC staff record it against this request and mark it paid");
    await expect(page.getByText("Final step: pay your fee")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Two-year recertification fee/ })).toHaveCount(0);
  }

  // Application Status shows the renewal, awaiting its fee.
  await page.goto("/account/applications");
  const card = cardOf(page.getByRole("heading", { name: "Renewal — CAC/CADAC/AADC", exact: true }).first());
  await expect(card).toBeVisible();
  await expect(card.getByRole("link", { name: "View packet" })).toBeVisible();
  if (result.created) {
    await expect(card.getByText("Submitted", { exact: true }).first()).toBeVisible();
    await expect(card.getByText("Not recorded")).toBeVisible();
    if (PAYMENTS_OFF) {
      await expect(paymentsPausedNotice(card)).toBeVisible();
      await expect(card.getByRole("link", { name: /Two-year credential renewal/ })).toHaveCount(0);
    }
  }
});

test("the unpaid invoice shows the payments-off notice instead of Pay Now", async ({ page }) => {
  test.skip(!PAYMENTS_OFF, "This environment has online payment switched on.");
  await page.goto("/account");
  // "Payments" is not in the menu while online payment is off.
  await expect(portalMenu(page).getByRole("link", { name: "Payments", exact: true })).toHaveCount(0);
  await portalMenu(page).getByRole("link", { name: "Invoices & Receipts" }).click();
  await expect(page).toHaveURL(/\/account\/invoices$/);
  await expect(page.getByRole("heading", { name: "Invoices & Receipts", level: 1 })).toBeVisible();

  const invoice = page.getByRole("row").filter({ hasText: holder.invoiceNumber });
  await expect(invoice).toHaveCount(1);
  await expect(invoice).toContainText(holder.invoiceDescription);
  await expect(invoice).toContainText(/\$\d+\.\d{2}/);
  await expect(paymentsPausedNotice(invoice)).toBeVisible();
  await expect(invoice.getByRole("button", { name: "Download Receipt" })).toHaveCount(0);
  // No card button anywhere on the page.
  await expect(page.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  await expect(page.getByText("1 open invoice", { exact: true })).toBeVisible();

  // The Payments page (reachable by URL) says the same and offers no checkout.
  await page.goto("/account/payments");
  await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible();
  await expect(paymentsPausedNotice(page).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Pay \$|Pay Now|Checkout/i })).toHaveCount(0);

  // And the checkout endpoints themselves refuse, so nothing can reach Stripe.
  const invoiceCheckout = await page.request.post("/api/stripe/invoice-checkout", { data: { invoice_id: "00000000-0000-4000-8000-000000000000" } });
  expect(invoiceCheckout.status()).toBe(503);
  expect(await invoiceCheckout.json()).toEqual({ error: "payments_paused" });
  const checkout = await page.request.post("/api/stripe/checkout", { data: { slug: "certification-renewal-2-year-credential-renewal-fee" } });
  expect(checkout.status()).toBe(503);
  expect((await checkout.json()).error).toBe("payments_paused");
});
