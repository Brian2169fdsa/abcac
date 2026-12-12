/**
 * Payments ON, part 3: a successful payment, all the way through.
 *
 * For each kind of payment: the member pays on the hosted page → the signed webhook arrives →
 * "Payment confirmed" → the record moves forward as the webhook intends → the member sees the
 * payment under Invoices & Receipts with the right amount → staff see it in Finance labelled as a
 * card payment → the member has an in-portal notice (no receipt email is sent on the local stack,
 * where Resend is not configured, and the page does not claim one was).
 */
import {
  applicationCard, cents, createAccount, db, expect, expectDeliveredOk, financeRows, hydrated, insertApplication, insertCertification, insertInvoice,
  insertReciprocity, insertTestingRequest, invoiceRow, mailTo, notificationsOf, onCheckout, openCheckout, payOnPage, paymentsOf, paymentsSuite,
  plainUsd, proceedOnPaymentsPage, product, receiptRow, row, signedIn, stub, submissionsOf, tasksOf, test, usd, RUN_ID, checkoutClick,
  type Page, type TestAccount,
} from "./fixtures";

paymentsSuite();

let staff: TestAccount;
let staffPage: Page;

test.beforeAll(async ({ browser }) => {
  staff = await createAccount("staff-success", { staff: true });
  ({ page: staffPage } = await signedIn(browser, staff));
});
test.afterAll(async () => { await staffPage?.context().close(); });

/** What every successful card payment must leave behind, whatever it paid for. */
async function expectPaidEverywhere(args: {
  member: TestAccount; page: Page; sessionId: string; productName: string; amountCents: number; mode?: "payment" | "subscription";
  request: import("playwright/test").APIRequestContext;
}) {
  const { member, page, sessionId, productName, amountCents } = args;
  await expectDeliveredOk(sessionId, "checkout.session.completed");

  // The record of the money.
  const payments = (await paymentsOf(member.id)).filter((p) => p.stripe_session_id === sessionId);
  expect(payments, "exactly one payment recorded for the session").toHaveLength(1);
  expect(payments[0]).toMatchObject({ status: "paid", amount_cents: amountCents, currency: "usd", product_name: productName, mode: args.mode ?? "payment", member_id: member.id });
  const submission = (await submissionsOf(member.id)).find((s) => s.id === payments[0].payment_submission_id);
  expect(submission).toMatchObject({ status: "paid", stripe_session_id: sessionId });

  // The member: Invoices & Receipts.
  await page.goto("/account/invoices");
  const receipt = receiptRow(page, productName);
  await expect(receipt).toHaveCount(1);
  await expect(receipt).toContainText(plainUsd(amountCents));
  await expect(receipt).toContainText("Paid");
  await expect(receipt.getByRole("button", { name: /Receipt/ })).toBeVisible();
  // The Stripe customer is now on file, so the billing portal link is offered.
  await expect(page.getByRole("link", { name: "Manage billing / subscription" })).toBeVisible();

  // The member: an in-portal notice. No email leaves the local stack (Resend is not configured).
  const notices = (await notificationsOf(member.id)).filter((n) => n.title === "Payment received");
  expect(notices.filter((n) => String(n.body).includes(productName)), "one 'Payment received' notice for this payment").toHaveLength(1);
  expect(notices.find((n) => String(n.body).includes(productName))!.body).toContain(usd(amountCents));
  expect(await mailTo(args.request, member.email), "no portal email without Resend").toBe(0);

  // Staff: Finance shows it as a card payment.
  const rows = await financeRows(staffPage, member);
  const financeRow = rows.filter({ hasText: productName });
  await expect(financeRow).toHaveCount(1);
  await expect(financeRow).toContainText("Card (Stripe)");
  await expect(financeRow).toContainText(usd(amountCents));
  await expect(financeRow).toContainText("Paid");
  await expect(financeRow).toContainText(member.fullName);
  return payments[0];
}

test("application fee → application moves into review", async ({ browser, request }) => {
  const member = await createAccount("member-okapp");
  const application = await insertApplication(member, "initial", "CADAC");
  const slug = "initial-certification-full-application-exam-fee";
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, slug, { applicationId: application.id });
  const session = await onCheckout(page);
  await payOnPage(page);
  await expect(page.getByText(`Thank you for your ${product(slug).name} payment.`)).toBeVisible();
  // Resend is not configured here: the page must not claim a receipt was emailed.
  await expect(page.getByText("A receipt has been emailed to you.")).toHaveCount(0);
  await expect(page.getByText("Your receipt is under Invoices & Receipts in your member account.")).toBeVisible();
  await page.getByRole("link", { name: "Track Application" }).click();
  await page.waitForURL((url) => url.pathname === "/account/applications");

  expect((await row("applications", application.id)).status).toBe("under_review");
  const card = applicationCard(page, "Initial — CADAC");
  await expect(card.getByText("Paid", { exact: true })).toBeVisible();
  await expect(card.getByText("Complete the payment linked to this application")).toHaveCount(0);
  const payment = await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product(slug).name, amountCents: cents(slug), request });
  expect(payment.application_id).toBe(application.id);
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Application fee received")).toHaveLength(1);
  await context.close();
});

test("renewal fee paid on the counselor recertification packet → staff approve the renewal on that fee and the packet closes", async ({ browser, request }) => {
  // The portal files CAC, CADAC and AADC renewals on one packet, stored as "CAC/CADAC/AADC".
  const member = await createAccount("member-okrenew");
  const certNumber = `PAY-${RUN_ID}-RN`;
  const credential = await insertCertification(member, "CADAC", certNumber, 45);
  const application = await insertApplication(member, "renewal", "CAC/CADAC/AADC");
  const slug = "certification-renewal-2-year-credential-renewal-fee";
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, slug, { applicationId: application.id });
  const session = await onCheckout(page);
  await payOnPage(page);
  await expect(page.getByText(`Thank you for your ${product(slug).name} payment.`)).toBeVisible();
  const payment = await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product(slug).name, amountCents: cents(slug), request });
  expect(payment.application_id).toBe(application.id);
  expect((await row("applications", application.id)).status).toBe("under_review");

  // Staff: the renewals pipeline credits the card payment to this credential — no "approve without a fee".
  await staffPage.goto(`/admin/renewals?q=${encodeURIComponent(member.lastName)}`);
  const pipelineRow = staffPage.getByRole("row").filter({ hasText: certNumber });
  await expect(pipelineRow).toContainText("Paid — processing");
  await expect(pipelineRow).toContainText(`Paid ${usd(cents(slug))}`);
  const open = pipelineRow.getByRole("button", { name: "Approve renewal" });
  await hydrated(open);
  await open.click();
  await expect(pipelineRow.getByText(/^Renewal fee on file: \$150\.00 paid [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/)).toBeVisible();
  await expect(pipelineRow.getByRole("checkbox", { name: "Approve without a recorded renewal fee" })).toHaveCount(0);
  await pipelineRow.getByRole("button", { name: "Confirm renewal" }).click();
  // The button reads "Saving…" while the approval is stored; wait for the form itself to go.
  await expect(staffPage.getByText(`Approve renewal — CADAC #${certNumber}`)).toHaveCount(0, { timeout: 30_000 });
  await expect(staffPage.getByRole("alert").filter({ hasText: /could not be saved|No renewal fee|Give the reason/ })).toHaveCount(0);

  // The credential moved out by its cycle, and the member's packet is closed rather than left "in review".
  const renewed = await row("certifications", credential.id);
  expect(renewed.status).toBe("active");
  expect(new Date(renewed.expiration_date).getTime() - new Date(credential.expiration_date).getTime()).toBeGreaterThan(300 * 24 * 60 * 60 * 1000);
  expect((await row("applications", application.id)).status).toBe("approved");
  await page.goto("/account/applications");
  await expect(page.getByText("Complete the payment linked to this application")).toHaveCount(0);
  await expect(page.getByText("Not recorded")).toHaveCount(0);
  await context.close();
});

test("exam registration → request is paid and staff get the pre-registration task", async ({ browser, request }) => {
  const member = await createAccount("member-okexam");
  const testing = await insertTestingRequest(member, { mode: "in_person", examCode: "ADC" });
  const { context, page } = await signedIn(browser, member);
  await page.goto(`/account/testing/checkout?id=${testing.id}`);
  const pay = page.getByRole("button", { name: "Continue to secure payment" });
  await hydrated(pay);
  await pay.click();
  const session = await onCheckout(page);
  await payOnPage(page);
  await page.getByRole("link", { name: "Track Exam Registration" }).click();
  await page.waitForURL((url) => url.pathname === "/account/testing");

  const after = await row("testing_requests", testing.id);
  expect(after).toMatchObject({ status: "paid", payment_status: "paid", stripe_session_id: session.id });
  expect(after.paid_at).toBeTruthy();
  const tasks = (await tasksOf(member.id)).filter((t) => t.title === "Pre-register ADC exam candidate with SMT");
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({ status: "open", priority: "high", visible_to_member: false });
  expect((await notificationsOf(member.id)).filter((n) => n.title === "Exam registration payment received")).toHaveLength(1);
  // The member can no longer open the payment page for it.
  await expect(page.locator(`a[href="/account/testing/checkout?id=${testing.id}"]`)).toHaveCount(0);
  await expectPaidEverywhere({ member, page, sessionId: session.id, productName: "IC&RC ADC exam pre-registration", amountCents: cents("testing-for-licensure-with-azbbhe"), request });
  // Staff see the task.
  await staffPage.goto(`/admin/testing/${testing.id}`);
  await expect(staffPage.getByText(member.email).first()).toBeVisible();
  await context.close();
});

test("invoice → invoice is paid", async ({ browser, request }) => {
  const member = await createAccount("member-okinv");
  const description = `Renewal invoice ${RUN_ID}`;
  const invoice = await insertInvoice(member, description, 15000);
  const { context, page } = await signedIn(browser, member);
  await page.goto("/account/invoices");
  const pay = invoiceRow(page, invoice.invoice_number).getByRole("button", { name: "Pay Now" });
  await hydrated(pay);
  await pay.click();
  const session = await onCheckout(page);
  await checkoutClick(page, "Pay");
  await page.waitForURL((url) => url.pathname === "/account/invoices" && url.searchParams.get("paid") === "1");
  await expect(page.getByRole("status").filter({ hasText: "your payment was received" })).toBeVisible();

  const after = await row("invoices", invoice.id);
  expect(after.status).toBe("paid");
  expect(after.paid_at).toBeTruthy();
  expect(after.stripe_payment_intent).toBe(session.payment_intent ?? (await stub.session(session.id)).payment_intent);
  const line = invoiceRow(page, invoice.invoice_number).first();
  await expect(line).toContainText("Paid");
  await expect(line.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  await expect(page.getByText("0 open invoices")).toBeVisible();
  await expectPaidEverywhere({ member, page, sessionId: session.id, productName: description, amountCents: 15000, request });
  // The money is counted once: the invoice and its payment are the same $150.
  await expect(page.getByText("Total paid").locator("xpath=following-sibling::div[1]")).toHaveText("$150.00");
  await context.close();
});

test("reciprocity → the transfer fee is paid on the request", async ({ browser, request }) => {
  const member = await createAccount("member-okrec");
  const destination = `Nevada Board ${RUN_ID}`;
  const reciprocity = await insertReciprocity(member, destination);
  const { context, page } = await signedIn(browser, member);
  await page.goto("/account/requests");
  const pay = page.getByRole("button", { name: /^Pay \$150\.00 fee$/ });
  await hydrated(pay);
  await pay.click();
  const session = await onCheckout(page);
  await payOnPage(page);
  await page.getByRole("link", { name: "Track Reciprocity Request" }).click();
  await page.waitForURL((url) => url.pathname === "/account/requests");

  expect(await row("reciprocity_requests", reciprocity.id)).toMatchObject({ payment_status: "paid", stripe_session_id: session.id, status: "pending" });
  await expect(page.getByText(`OUT of AZ: CADAC → ${destination} · fee paid`)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay \$150\.00 fee$/ })).toHaveCount(0);
  await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product("icrc-reciprocity-transfer").name, amountCents: cents("icrc-reciprocity-transfer"), request });
  await context.close();
});

test("certification sync → the request moves into review and stops asking for payment", async ({ browser, request }) => {
  const member = await createAccount("member-oksync");
  await insertCertification(member, "CAC", `PAY-${RUN_ID}-S1`, 100);
  await insertCertification(member, "CADAC", `PAY-${RUN_ID}-S2`, 200);
  const { context, page } = await signedIn(browser, member);
  await page.goto("/account/certification-sync");
  const submit = page.getByRole("button", { name: /^Submit (request|and pay)/ });
  await hydrated(submit);
  for (const box of await page.locator('label:has-text("Expires") input[type="checkbox"]').all()) await box.check();
  await page.getByText("I request that ABCAC synchronize the selected credentials").click();
  await page.getByLabel(/Electronic signature/).fill(member.fullName);
  await submit.click();
  const session = await onCheckout(page);
  const months = Number(session.metadata.sync_months);
  expect(months).toBeGreaterThanOrEqual(3);
  expect(session.amount_total).toBe(months * cents("certification-sync"));
  const applicationId = session.metadata.sync_application_id;
  await payOnPage(page);
  await page.getByRole("link", { name: "Track Certification Sync" }).click();
  await page.waitForURL((url) => url.pathname === "/account/certification-sync");

  expect((await row("applications", applicationId)).status).toBe("under_review");
  await expect(page.getByText(`Your one-time payment of ${plainUsd(session.amount_total)} was received and ABCAC is reviewing the request.`)).toBeVisible();
  await expect(page.getByRole("button", { name: /securely$/ })).toHaveCount(0);
  await expect(page.getByText("if you have not already paid")).toHaveCount(0);
  // Staff's review task now says the payment arrived.
  const tasks = (await tasksOf(member.id)).filter((t) => t.title === "Review certification sync request");
  expect(tasks).toHaveLength(1);
  expect(tasks[0].detail).toContain("Certification Sync payment received");
  // Paying does not change any credential date by itself.
  const { data: certs } = await db().from("certifications").select("cert_number,expiration_date").eq("member_id", member.id).order("cert_number");
  expect(new Set(certs!.map((c) => c.expiration_date)).size).toBe(2);
  await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product("certification-sync").name, amountCents: session.amount_total, request });
  await context.close();
});

test("printed certificate copy → recorded as a general payment", async ({ browser, request }) => {
  const member = await createAccount("member-okcopy");
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, "printed-certificate-copy");
  const session = await onCheckout(page);
  await payOnPage(page);
  await expect(page.getByRole("link", { name: "View Payments" })).toBeVisible();
  const payment = await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product("printed-certificate-copy").name, amountCents: cents("printed-certificate-copy"), request });
  expect(payment.application_id).toBeNull();
  // The customer the stand-in created is stored for the billing portal.
  expect((await row("profiles", member.id)).stripe_customer_id).toMatch(/^cus_/);
  await context.close();
});

test("CEU provider annual fee → one subscription payment, not two", async ({ browser, request }) => {
  const member = await createAccount("member-oksub");
  const slug = "annual-credential-fee-approved-ceu-providers";
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, slug);
  const session = await onCheckout(page);
  await payOnPage(page);
  // The first invoice of a subscription arrives as invoice.paid AND checkout.session.completed:
  // the money must be recorded once.
  await expectDeliveredOk(session.id, "invoice.paid");
  expect(await paymentsOf(member.id)).toHaveLength(1);
  await expectPaidEverywhere({ member, page, sessionId: session.id, productName: product(slug).name, amountCents: cents(slug), mode: "subscription", request });
  // A second purchase goes to checkout with the stored customer (no second customer is created).
  const again = await openCheckout(page, { slug, paymentForm: { firstName: member.firstName, lastName: member.lastName, email: member.email, phone: "(480) 555-0142" } });
  expect(again.customer).toBe((await row("profiles", member.id)).stripe_customer_id);
  await context.close();
});
