/**
 * Payments ON, part 4: checkouts that do NOT end in a card payment.
 * Cancelled, expired, declined, delayed (bank) payments that fail, and delayed payments that clear.
 */
import {
  applicationCard, cents, checkoutClick, createAccount, expect, hydrated, insertApplication, insertCertification, insertInvoice, insertTestingRequest,
  invoiceRow, billingNoticesOf, onCheckout, openCheckout, payOnPage, paymentsOf, paymentsSuite, postCheckout, proceedOnPaymentsPage, row, signedIn, stub,
  submissionsOf, tasksOf, test, RUN_ID,
} from "./fixtures";

paymentsSuite();

const FEE = "initial-certification-full-application-exam-fee";

test("cancel: nothing is paid, and trying again goes back to the same checkout", async ({ browser }) => {
  const member = await createAccount("member-cancel");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  const first = await onCheckout(page);
  await checkoutClick(page, "Cancel");
  await page.waitForURL((url) => url.pathname === "/account/applications");

  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("applications", application.id)).status).toBe("submitted");
  const card = applicationCard(page, "Initial — CAC");
  await expect(card.getByText("Not recorded")).toBeVisible();
  await expect(card.getByText("Complete the payment linked to this application")).toBeVisible();
  expect(await billingNoticesOf(member.id)).toHaveLength(0);

  // Retry from the same link: the open session is reused (no second payable session exists).
  await card.getByRole("link", { name: /^Application \+ in-person exam/ }).click();
  await proceedOnPaymentsPage(page, FEE, { goto: false });
  const second = await onCheckout(page);
  expect(second.id).toBe(first.id);
  expect((await stub.sessionsOf(member.id)).filter((s) => s.status === "open")).toHaveLength(1);
  await payOnPage(page);
  expect(await paymentsOf(member.id)).toHaveLength(1);
  expect((await row("applications", application.id)).status).toBe("under_review");
  await context.close();
});

test("expired checkout: the payment form is closed, the sync request is editable again, and a new checkout can start", async ({ browser }) => {
  const member = await createAccount("member-expired");
  await insertCertification(member, "CAC", `PAY-${RUN_ID}-X1`, 90);
  await insertCertification(member, "CADAC", `PAY-${RUN_ID}-X2`, 190);
  const { context, page } = await signedIn(browser, member);
  await page.goto("/account/certification-sync");
  const submit = page.getByRole("button", { name: /^Submit (request|and pay)/ });
  await hydrated(submit);
  for (const box of await page.locator('label:has-text("Expires") input[type="checkbox"]').all()) await box.check();
  await page.getByText("I request that ABCAC synchronize the selected credentials").click();
  await page.getByLabel(/Electronic signature/).fill(member.fullName);
  await submit.click();
  const first = await onCheckout(page);
  const applicationId = first.metadata.sync_application_id;

  // While the checkout is open the request is locked against edits: an open payment form exists.
  const open = (await submissionsOf(member.id)).filter((s) => s.linked_record_id === applicationId);
  expect(open.map((s) => s.status)).toEqual(["checkout_created"]);

  // Stripe expires the session (24 hours later, or when the member abandons it).
  const expired = await stub.emit({ type: "checkout.session.expired", session_id: first.id });
  expect(expired.delivery.status).toBe(200);
  const closed = (await submissionsOf(member.id)).filter((s) => s.linked_record_id === applicationId);
  expect(closed.map((s) => s.status), "the edit lock (an open or paid payment form) is released").toEqual(["cancelled"]);
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("applications", applicationId)).status).toBe("submitted");
  expect(await billingNoticesOf(member.id)).toHaveLength(0);

  // The hosted page of the expired session can no longer be paid.
  await page.reload();
  await expect(page.getByRole("status")).toContainText(/expired/i);
  await expect(page.getByRole("button", { name: "Pay", exact: true })).toHaveCount(0);

  // The member returns and pays: a NEW session, for the same amount.
  await page.goto("/account/certification-sync");
  const pay = page.getByRole("button", { name: /^Pay \$[\d.]+ securely$/ });
  await hydrated(pay);
  await pay.click();
  const second = await onCheckout(page);
  expect(second.id).not.toBe(first.id);
  expect(second.amount_total).toBe(first.amount_total);
  await payOnPage(page);
  expect((await row("applications", applicationId)).status).toBe("under_review");
  expect((await paymentsOf(member.id)).map((p) => p.stripe_session_id)).toEqual([second.id]);
  await context.close();
});

test("card declined: the member is told, nothing is recorded, and a second card works", async ({ browser }) => {
  const member = await createAccount("member-declined");
  const testing = await insertTestingRequest(member, { mode: "in_person", examCode: "ADC" });
  const { context, page } = await signedIn(browser, member);
  await page.goto(`/account/testing/checkout?id=${testing.id}`);
  const start = page.getByRole("button", { name: "Continue to secure payment" });
  await hydrated(start);
  await start.click();
  const session = await onCheckout(page);
  await checkoutClick(page, "Card declined");
  await expect(page.getByRole("alert").filter({ hasText: "declined" })).toContainText("Your card was declined.");
  // Stripe tells the app (payment_intent.payment_failed); the app must accept it and change nothing.
  const failed = (await stub.events(session.id)).filter((e) => e.type === "payment_intent.payment_failed");
  expect(failed).toHaveLength(1);
  expect((await stub.deliveries(failed[0].id)).map((d) => d.status)).toEqual([200]);
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect(await row("testing_requests", testing.id)).toMatchObject({ status: "awaiting_payment", payment_status: "unpaid" });
  expect(await tasksOf(member.id)).toHaveLength(0);
  expect((await stub.session(session.id)).status).toBe("open");

  // In the portal the registration still reads as awaiting payment.
  const portal = await context.newPage();
  await portal.goto("/account/testing");
  await expect(portal.locator(`a[href="/account/testing/checkout?id=${testing.id}"]`)).toBeVisible();
  await portal.close();

  // Another card on the same checkout page succeeds.
  await payOnPage(page);
  expect(await row("testing_requests", testing.id)).toMatchObject({ status: "paid", payment_status: "paid" });
  expect(await paymentsOf(member.id)).toHaveLength(1);
  await context.close();
});

test("bank payment still clearing: shown as processing, not paid, and cannot be paid twice — then it fails", async ({ browser }) => {
  const member = await createAccount("member-asyncfail");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  const session = await onCheckout(page);
  await checkoutClick(page, "Pay later (async)");
  await page.waitForURL((url) => url.pathname === "/checkout/success");
  // Not "Payment confirmed": the money has not arrived.
  await expect(page.getByRole("heading", { name: "Payment processing", level: 1 })).toBeVisible();
  await expect(page.getByText("It is not marked paid yet")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Payment confirmed" })).toHaveCount(0);

  const completed = (await stub.events(session.id)).filter((e) => e.type === "checkout.session.completed");
  expect((await stub.deliveries(completed[0].id)).map((d) => d.status)).toEqual([200]);
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("applications", application.id)).status).toBe("submitted");
  expect(await billingNoticesOf(member.id)).toHaveLength(0);

  // Application Status still says the fee is not recorded. Trying to pay again is refused with a clear sentence.
  await page.goto("/account/applications");
  await expect(applicationCard(page, "Initial — CAC").getByText("Not recorded")).toBeVisible();
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  await expect(page.getByText("A payment for this was just submitted and is still being confirmed. You do not need to pay again — refresh this page in a minute to see it.")).toBeVisible();
  expect((await stub.sessionsOf(member.id))).toHaveLength(1);

  // The bank payment fails.
  const failure = await stub.emit({ type: "checkout.session.async_payment_failed", session_id: session.id });
  expect(failure.delivery.status).toBe(200);
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("applications", application.id)).status).toBe("submitted");
  expect((await submissionsOf(member.id)).map((s) => s.status)).toEqual(["cancelled"]);
  const notices = await billingNoticesOf(member.id);
  expect(notices.map((n) => n.title)).toEqual(["Payment did not go through"]);
  expect(notices[0].link).toBe("/account/applications");
  // Redelivered: still one notice.
  expect((await stub.redeliver(failure.event.id)).delivery.status).toBe(200);
  expect(await billingNoticesOf(member.id)).toHaveLength(1);

  // The member can now pay again, by card, on a new checkout.
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  const retry = await onCheckout(page);
  expect(retry.id).not.toBe(session.id);
  await payOnPage(page);
  expect((await row("applications", application.id)).status).toBe("under_review");
  expect(await paymentsOf(member.id)).toHaveLength(1);
  await context.close();
});

test("bank payment that clears later: paid when Stripe says so, not before", async ({ browser }) => {
  const member = await createAccount("member-asyncok");
  const invoice = await insertInvoice(member, `Bank-paid invoice ${RUN_ID}`, 8000);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  await checkoutClick(page, "Pay later (async)");
  await page.waitForURL((url) => url.pathname === "/account/invoices");
  expect((await row("invoices", invoice.id)).status).toBe("unpaid");
  expect(await paymentsOf(member.id)).toHaveLength(0);

  // The invoice still shows Pay Now; pressing it explains that a payment is on its way.
  const pay = invoiceRow(page, invoice.invoice_number).getByRole("button", { name: "Pay Now" });
  await hydrated(pay);
  await pay.click();
  await expect(page.getByRole("alert").filter({ hasText: "payment" })).toContainText("A payment for this invoice was just submitted and is still being confirmed. You do not need to pay again");
  expect((await postCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout")).status).toBe(409);

  const cleared = await stub.emit({ type: "checkout.session.async_payment_succeeded", session_id: session.id });
  expect(cleared.delivery.status).toBe(200);
  expect((await row("invoices", invoice.id)).status).toBe("paid");
  const payments = await paymentsOf(member.id);
  expect(payments).toHaveLength(1);
  expect(payments[0]).toMatchObject({ status: "paid", amount_cents: 8000, stripe_session_id: session.id });
  // (The database announces every new invoice itself; that notice is not the payment code's.)
  expect((await billingNoticesOf(member.id)).map((n) => n.title).filter((title) => !title.startsWith("New invoice"))).toEqual(["Payment received"]);
  await page.reload();
  await expect(invoiceRow(page, invoice.invoice_number).first()).toContainText("Paid");
  await expect(page.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  await context.close();
});
