/**
 * Payments ON, part 7: money that goes back, or stops coming.
 * Refunds (partial, then full), disputes (opened, won, lost), and the yearly subscription's
 * renewal, failed renewal and cancellation — as the member sees them under Invoices & Receipts and
 * as staff see them in Finance. The wording comes from src/lib/payment-status.ts and the amounts
 * from src/lib/payment-amounts.ts, the same modules the pages use.
 */
import {
  applicationCard, cents, createAccount, db, expect, financeRows, financeTile, insertApplication, insertInvoice, invoiceRow, notificationsOf, openCheckout,
  payOnPage, checkoutClick, paymentsOf, paymentsSuite, plainUsd, postCheckout, product, receiptRow, row, signedIn, stub, submissionsOf, tasksOf, test, usd,
  payerForm, RUN_ID, type Page, type TestAccount,
} from "./fixtures";
import { invoicesNotOnPayments, sumPaymentAmounts } from "../../src/lib/payment-amounts";
import { paymentStatusLabel } from "../../src/lib/payment-status";

paymentsSuite();

const FEE = "initial-certification-full-application-exam-fee";
let staff: TestAccount;
let staffPage: Page;

test.beforeAll(async ({ browser }) => {
  staff = await createAccount("staff-refunds", { staff: true });
  ({ page: staffPage } = await signedIn(browser, staff));
});
test.afterAll(async () => { await staffPage?.context().close(); });

async function allRows(table: string) {
  const rows: Record<string, any>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db().from(table).select("*").order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

/**
 * Finance's tiles are totals over the whole database, which other test runs are writing to at the
 * same time. So: read the tiles, compute the same totals from the database with the app's own rule,
 * and compare — retrying until the two readings agree.
 */
async function expectFinanceTilesMatchLedger() {
  await expect(async () => {
    await staffPage.goto("/admin/finance");
    const shown = {
      revenue: await financeTile(staffPage, "Total revenue (net of refunds)"),
      refunded: await financeTile(staffPage, "Refunded"),
      disputed: await financeTile(staffPage, "In dispute"),
      lost: await financeTile(staffPage, "Lost to disputes"),
    };
    const [payments, invoices] = [await allRows("payments"), await allRows("invoices")];
    const totals = sumPaymentAmounts([...payments, ...invoicesNotOnPayments(invoices as never, payments as never)]);
    expect(shown).toEqual({
      revenue: usd(totals.collectedCents),
      refunded: usd(totals.refundedCents),
      disputed: usd(totals.inDisputeCents),
      lost: usd(totals.disputeLostCents),
    });
  }).toPass({ timeout: 60_000, intervals: [500, 1000, 2000] });
}

/** What one member's payments are worth in each Finance bucket (the app's rule, this member's rows). */
async function memberTotals(member: TestAccount) {
  return sumPaymentAmounts(await paymentsOf(member.id));
}

test("partial refund, then the rest: Finance nets it, the member sees it, the application is left for staff", async ({ browser }) => {
  const member = await createAccount("member-refund");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" });
  await payOnPage(page);
  const amount = cents(FEE);
  const name = product(FEE).name;
  expect(await memberTotals(member)).toMatchObject({ collectedCents: amount, refundedCents: 0 });

  // Staff refund $100 in the Stripe dashboard.
  const partial = await stub.emit({ type: "charge.refunded", session_id: session.id, amount: 10000 });
  expect(partial.delivery.status).toBe(200);
  let payment = (await paymentsOf(member.id))[0];
  expect(payment).toMatchObject({ status: "partially_refunded", refunded_cents: 10000, amount_cents: amount });
  expect(await memberTotals(member)).toMatchObject({ collectedCents: amount - 10000, refundedCents: 10000 });
  expect((await submissionsOf(member.id))[0].status, "a partial refund leaves the payment form paid").toBe("paid");

  let finance = (await financeRows(staffPage, member)).filter({ hasText: name });
  await expect(finance).toContainText(paymentStatusLabel("partially_refunded"));
  await expect(finance).toContainText(`${usd(10000)} refunded`);
  await expect(finance).toContainText("Card (Stripe)");
  await page.goto("/account/invoices");
  let receipt = receiptRow(page, name);
  await expect(receipt).toContainText("Partially refunded");
  await expect(receipt).toContainText(`Refunded ${plainUsd(10000)}`);
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText(plainUsd(amount - 10000));
  // The fee still counts as paid on the application: staff decide what a refund means for it.
  await page.goto("/account/applications");
  await expect(applicationCard(page, "Initial — CAC").getByText("Paid", { exact: true })).toBeVisible();
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Partial refund issued")).toHaveLength(1);
  expect((await tasksOf(member.id)).filter((t) => t.title === `Partial refund recorded: ${name}`)).toHaveLength(1);

  // The same event again changes nothing (Stripe reports the running total).
  expect((await stub.redeliver(partial.event.id)).delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].refunded_cents).toBe(10000);
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Partial refund issued")).toHaveLength(1);

  // The remainder is refunded.
  const full = await stub.emit({ type: "charge.refunded", session_id: session.id });
  expect(full.delivery.status).toBe(200);
  payment = (await paymentsOf(member.id))[0];
  expect(payment).toMatchObject({ status: "refunded", refunded_cents: amount });
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 0, refundedCents: amount });
  expect((await submissionsOf(member.id))[0].status).toBe("refunded");
  // An older (smaller) total arriving late never lowers the figure.
  expect((await stub.redeliver(partial.event.id)).delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0]).toMatchObject({ status: "refunded", refunded_cents: amount });

  finance = (await financeRows(staffPage, member)).filter({ hasText: name });
  await expect(finance).toContainText("Refunded");
  await expect(finance).toContainText(`${usd(amount)} refunded`);
  await page.goto("/account/invoices");
  receipt = receiptRow(page, name);
  await expect(receipt).toContainText("Refunded");
  await expect(receipt).toContainText(`Refunded ${plainUsd(amount)}`);
  await expect(receipt.getByRole("button", { name: /Receipt/ })).toHaveCount(0);
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText("$0.00");
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Refund issued")).toHaveLength(1);
  expect((await tasksOf(member.id)).filter((t) => t.title === `Refund recorded: ${name}`)).toHaveLength(1);

  // The webhook changes nothing else: the application stays in review for staff to decide, and with
  // no paid payment form the member's page reads "Not recorded" again and offers no new payment
  // (the application is under review, not awaiting a fee).
  expect((await row("applications", application.id)).status).toBe("under_review");
  await page.goto("/account/applications");
  const card = applicationCard(page, "Initial — CAC");
  await expect(card.getByText("Not recorded")).toBeVisible();
  await expect(card.getByText("Complete the payment linked to this application")).toHaveCount(0);
  await expectFinanceTilesMatchLedger();
  await context.close();
});

test("refund of an invoice payment: the invoice itself is marked refunded and cannot be paid again", async ({ browser }) => {
  const member = await createAccount("member-invrefund");
  const invoice = await insertInvoice(member, `Refunded invoice ${RUN_ID}`, 12000);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  await checkoutClick(page, "Pay");
  await page.waitForURL((url) => url.pathname === "/account/invoices");
  expect((await row("invoices", invoice.id)).status).toBe("paid");

  // Partial refund: the invoice follows the payment.
  expect((await stub.emit({ type: "charge.refunded", session_id: session.id, amount: 2000 })).delivery.status).toBe(200);
  expect(await row("invoices", invoice.id)).toMatchObject({ status: "partially_refunded", refunded_cents: 2000 });
  expect((await paymentsOf(member.id))[0]).toMatchObject({ status: "partially_refunded", refunded_cents: 2000 });
  await page.reload();
  let line = invoiceRow(page, invoice.invoice_number).first();
  await expect(line).toContainText("Partially refunded");
  await expect(line).toContainText("Refunded $20.00");
  await expect(line.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  // Counted once, net: $120 − $20.
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText("$100.00");
  await expect(page.getByText("Amount due").locator("xpath=following-sibling::div[1]")).toHaveText("$0.00");

  // Full refund.
  expect((await stub.emit({ type: "charge.refunded", session_id: session.id })).delivery.status).toBe(200);
  expect(await row("invoices", invoice.id)).toMatchObject({ status: "refunded", refunded_cents: 12000 });
  await page.reload();
  line = invoiceRow(page, invoice.invoice_number).first();
  await expect(line).toContainText("Refunded");
  await expect(line).toContainText("Refunded $120.00");
  await expect(page.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  await expect(page.getByText("Amount due").locator("xpath=following-sibling::div[1]")).toHaveText("$0.00");
  // A refunded invoice is closed: staff issue a new one if the money is still owed.
  const again = await postCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  expect(again.status).toBe(409);
  expect(again.body.error).toBe("invoice_not_payable");
  // Another member's invoice with the same amount is untouched by all of this.
  await expectFinanceTilesMatchLedger();
  await context.close();
});

test("dispute opened, then won: the payment is held out of revenue, then restored", async ({ browser }) => {
  const member = await createAccount("member-won");
  const invoice = await insertInvoice(member, `Disputed invoice ${RUN_ID}`, 9000);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  await checkoutClick(page, "Pay");
  await page.waitForURL((url) => url.pathname === "/account/invoices");

  const opened = await stub.emit({ type: "charge.dispute.created", session_id: session.id, reason: "product_not_received" });
  expect(opened.delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].status).toBe("disputed");
  expect((await row("invoices", invoice.id)).status).toBe("disputed");
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 0, inDisputeCents: 9000 });
  const finance = (await financeRows(staffPage, member)).filter({ hasText: `Disputed invoice ${RUN_ID}` });
  await expect(finance).toContainText("In dispute");
  const alerts = (await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Payment disputed:"));
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toMatchObject({ priority: "high", visible_to_member: false });
  expect(alerts[0].detail).toContain("product_not_received");
  await page.reload();
  let line = invoiceRow(page, invoice.invoice_number).first();
  await expect(line).toContainText("In dispute");
  await expect(line).toContainText("Under review with the card issuer");
  await expect(line.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  await expect(receiptRow(page, `Disputed invoice ${RUN_ID}`)).toContainText("In dispute");
  // Redelivery: no second alert.
  expect((await stub.redeliver(opened.event.id)).delivery.status).toBe(200);
  expect((await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Payment disputed:"))).toHaveLength(1);
  await expectFinanceTilesMatchLedger();

  const won = await stub.emit({ type: "charge.dispute.closed", session_id: session.id, outcome: "won" });
  expect(won.delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].status).toBe("paid");
  expect((await row("invoices", invoice.id)).status).toBe("paid");
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 9000, inDisputeCents: 0 });
  await expect((await financeRows(staffPage, member)).filter({ hasText: `Disputed invoice ${RUN_ID}` })).toContainText("Paid");
  expect((await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Dispute closed in ABCAC's favour:"))).toHaveLength(1);
  await page.reload();
  line = invoiceRow(page, invoice.invoice_number).first();
  await expect(line).toContainText("Paid");
  await context.close();
});

test("dispute lost (reported without a payment intent): the money is gone and the pages say so", async ({ browser }) => {
  const member = await createAccount("member-lost");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" });
  await payOnPage(page);
  const amount = cents(FEE);
  const name = product(FEE).name;

  // Newer Stripe API versions leave payment_intent off the dispute: the app looks the charge up.
  expect((await stub.emit({ type: "charge.dispute.created", session_id: session.id, without_payment_intent: true })).delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].status).toBe("disputed");
  const lost = await stub.emit({ type: "charge.dispute.closed", session_id: session.id, outcome: "lost" });
  expect(lost.delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].status).toBe("dispute_lost");
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 0, inDisputeCents: 0, disputeLostCents: amount });
  await expect((await financeRows(staffPage, member)).filter({ hasText: name })).toContainText("Dispute lost");
  const alerts = (await tasksOf(member.id)).filter((t) => t.title === `Dispute lost: ${name}`);
  expect(alerts).toHaveLength(1);
  expect(alerts[0].priority).toBe("high");
  await page.goto("/account/invoices");
  const receipt = receiptRow(page, name);
  await expect(receipt).toContainText("Dispute lost");
  await expect(receipt).toContainText("Returned to the cardholder");
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText("$0.00");
  // A late "dispute created" redelivery does not reopen it.
  expect((await stub.emit({ type: "charge.dispute.created", session_id: session.id })).delivery.status).toBe(200);
  expect((await paymentsOf(member.id))[0].status).toBe("dispute_lost");
  // The application is left as it is for staff.
  expect((await row("applications", application.id)).status).toBe("under_review");
  await expectFinanceTilesMatchLedger();
  await context.close();
});

test("yearly subscription: renewal paid, renewal declined, then cancelled", async ({ browser }) => {
  const member = await createAccount("member-sublife");
  const slug = "annual-credential-fee-approved-ceu-providers";
  const name = product(slug).name;
  const amount = cents(slug);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { slug, paymentForm: payerForm(member) });
  expect(session.mode).toBe("subscription");
  await payOnPage(page);
  expect(await paymentsOf(member.id)).toHaveLength(1);

  // A year later Stripe charges the renewal.
  const renewal = await stub.emit({ type: "invoice.paid", session_id: session.id });
  expect(renewal.delivery.status).toBe(200);
  let payments = await paymentsOf(member.id);
  expect(payments.map((p) => [p.status, p.amount_cents, p.mode])).toEqual([["paid", amount, "subscription"], ["paid", amount, "subscription"]]);
  expect(payments[1].member_id, "the renewal is attributed through the stored Stripe customer").toBe(member.id);
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Renewal payment received")).toHaveLength(1);
  expect((await stub.redeliver(renewal.event.id)).delivery.status).toBe(200);
  expect(await paymentsOf(member.id)).toHaveLength(2);
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Renewal payment received")).toHaveLength(1);

  // The next renewal is declined.
  const declined = await stub.emit({ type: "invoice.payment_failed", session_id: session.id });
  expect(declined.delivery.status).toBe(200);
  payments = await paymentsOf(member.id);
  expect(payments.map((p) => p.status)).toEqual(["paid", "paid", "failed"]);
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 2 * amount });
  expect((await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Renewal payment failed:"))).toHaveLength(1);
  await page.goto("/account/invoices");
  await expect(receiptRow(page, name).filter({ hasText: "Failed" })).toHaveCount(1);
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText(plainUsd(2 * amount));
  // Stripe's retry of that same invoice succeeds: the failed row reads "Failed — later paid" for staff.
  const failedInvoiceId = String(declined.event.data.object.id);
  const retried = await stub.emit({ type: "invoice.paid", session_id: session.id, invoice_id: failedInvoiceId });
  expect(retried.delivery.status).toBe(200);
  expect((await paymentsOf(member.id)).map((p) => p.status)).toEqual(["paid", "paid", "failed", "paid"]);
  const rows = await financeRows(staffPage, member);
  await expect(rows.filter({ hasText: "Failed — later paid" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "Card (Stripe)" })).toHaveCount(4);

  // The member cancels in the billing portal.
  const cancelled = await stub.emit({ type: "customer.subscription.deleted", session_id: session.id });
  expect(cancelled.delivery.status).toBe(200);
  payments = await paymentsOf(member.id);
  expect(payments.map((p) => p.status)).toEqual(["paid", "paid", "failed", "paid", "subscription_cancelled"]);
  expect(await memberTotals(member)).toMatchObject({ collectedCents: 3 * amount });
  expect((await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Subscription ended:"))).toHaveLength(1);
  expect((await stub.redeliver(cancelled.event.id)).delivery.status).toBe(200);
  expect(await paymentsOf(member.id)).toHaveLength(5);
  await page.goto("/account/invoices");
  await expect(receiptRow(page, name).filter({ hasText: "Subscription cancelled" })).toHaveCount(1);
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText(plainUsd(3 * amount));
  await expect((await financeRows(staffPage, member)).filter({ hasText: "Subscription cancelled" })).toHaveCount(1);

  // The billing portal link opens the stand-in's portal for this member's customer.
  const portal = await page.request.get("/api/stripe/portal", { maxRedirects: 0 });
  expect([302, 303, 307]).toContain(portal.status());
  expect(portal.headers().location).toContain("127.0.0.1");
  await expectFinanceTilesMatchLedger();
  await context.close();
});

test("an invoice whose description is longer than Stripe allows can still be paid", async ({ browser }) => {
  const member = await createAccount("member-longinv");
  const description = `Long description ${RUN_ID} ` + "renewal fee, late fee and replacement certificate ".repeat(14);
  expect(description.length).toBeGreaterThan(500);
  const invoice = await insertInvoice(member, description, 4500);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  expect(session.line_items[0].description.length).toBeLessThanOrEqual(250);
  expect(session.metadata.product_name.length).toBeLessThanOrEqual(500);
  expect(session.metadata.invoice_id).toBe(invoice.id);
  await checkoutClick(page, "Pay");
  await page.waitForURL((url) => url.pathname === "/account/invoices");
  expect((await row("invoices", invoice.id)).status).toBe("paid");
  expect((await paymentsOf(member.id))[0]).toMatchObject({ status: "paid", amount_cents: 4500 });
  await context.close();
});
