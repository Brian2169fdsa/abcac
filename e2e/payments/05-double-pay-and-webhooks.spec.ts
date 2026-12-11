/**
 * Payments ON, part 5: paying twice, and webhooks that misbehave.
 *   - a record that is already paid cannot be paid again, and the member is told why;
 *   - two tabs racing end with one payment;
 *   - two payments for one record (the case the portal cannot prevent) alert staff;
 *   - a webhook delivered twice records nothing twice and notifies nobody twice;
 *   - a webhook with a bad signature is refused and records nothing;
 *   - a webhook for a session the portal never created does not break anything;
 *   - a refund that arrives before the payment's own webhook is retried, not lost.
 */
import {
  applicationCard, cents, checkoutClick, createAccount, db, expect, hydrated, insertApplication, insertInvoice, insertReciprocity, insertTestingRequest,
  noticesAfterWelcome, onCheckout, openCheckout, payOnPage, paymentsOf, paymentsSuite, postCheckout, proceedOnPaymentsPage, row, signedIn, stub,
  submissionsOf, tasksOf, test, RUN_ID,
} from "./fixtures";

paymentsSuite();

const FEE = "initial-certification-full-application-exam-fee";

test("already paid: every pay surface refuses a second payment with a clear sentence", async ({ browser }) => {
  const member = await createAccount("member-twice");
  const application = await insertApplication(member, "initial", "CAC");
  const testing = await insertTestingRequest(member, { mode: "in_person" });
  const invoice = await insertInvoice(member, `Paid-once invoice ${RUN_ID}`, 4000);
  const reciprocity = await insertReciprocity(member, `Utah Board ${RUN_ID}`);
  const { context, page } = await signedIn(browser, member);

  // Pay all four once.
  await openCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" }); await payOnPage(page);
  await openCheckout(page, { testingRequestId: testing.id }); await payOnPage(page);
  await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout"); await checkoutClick(page, "Pay"); await page.waitForURL((url) => url.pathname === "/account/invoices");
  await openCheckout(page, { slug: "icrc-reciprocity-transfer", reciprocityRequestId: reciprocity.id }); await payOnPage(page);
  expect(await paymentsOf(member.id)).toHaveLength(4);
  const sessionsBefore = (await stub.sessionsOf(member.id)).length;

  // Application: the pay links are gone, and the direct address answers with a sentence, not a checkout.
  await page.goto("/account/applications");
  await expect(applicationCard(page, "Initial — CAC").getByRole("link", { name: /^Application \+/ })).toHaveCount(0);
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  await expect(page.getByText("The fee for this application has already been paid. You do not need to pay again.")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/account/payments");

  // Exam registration: the payment page for a paid request sends the member back to the list.
  await page.goto(`/account/testing/checkout?id=${testing.id}`);
  await page.waitForURL((url) => url.pathname === "/account/testing");
  const exam = await postCheckout(page, { testingRequestId: testing.id });
  expect(exam.status).toBe(409);
  expect(exam.body).toMatchObject({ error: "already_paid", message: "This exam registration has already been paid. You do not need to pay again." });

  // Invoice: no Pay Now; the API refuses.
  await page.goto("/account/invoices");
  await expect(page.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  const again = await postCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  expect(again.status).toBe(409);
  expect(again.body.error).toBe("already_paid");

  // Reciprocity: no pay button on the request; the API refuses.
  await page.goto("/account/requests");
  await expect(page.getByRole("button", { name: /^Pay \$150\.00 fee$/ })).toHaveCount(0);
  const transfer = await postCheckout(page, { slug: "icrc-reciprocity-transfer", reciprocityRequestId: reciprocity.id });
  expect(transfer.status).toBe(409);
  expect(transfer.body).toMatchObject({ error: "already_paid", message: "The fee for this reciprocity request has already been paid. You do not need to pay again." });

  expect((await stub.sessionsOf(member.id)).length, "no new checkout session was created by any refusal").toBe(sessionsBefore);
  expect(await paymentsOf(member.id)).toHaveLength(4);
  await context.close();
});

test("two tabs: both land on the same checkout, one pays, the other cannot pay again", async ({ browser }) => {
  const member = await createAccount("member-tabs");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page: tabA } = await signedIn(browser, member);
  const tabB = await context.newPage();
  await proceedOnPaymentsPage(tabA, FEE, { applicationId: application.id });
  const a = await onCheckout(tabA);
  await proceedOnPaymentsPage(tabB, FEE, { applicationId: application.id });
  const b = await onCheckout(tabB);
  expect(b.id, "the second tab reuses the open session").toBe(a.id);
  expect(await stub.sessionsOf(member.id)).toHaveLength(1);

  await payOnPage(tabA);
  // Tab B still shows the hosted page; pressing Pay there does not charge again.
  await checkoutClick(tabB, "Pay");
  await expect(tabB.getByRole("status")).toContainText(/already (been )?(paid|completed)|complete/i);
  expect(await paymentsOf(member.id)).toHaveLength(1);
  expect((await row("applications", application.id)).status).toBe("under_review");
  // And a third attempt from the portal is refused.
  await proceedOnPaymentsPage(tabB, FEE, { applicationId: application.id });
  await expect(tabB.getByText("The fee for this application has already been paid. You do not need to pay again.")).toBeVisible();
  await context.close();
});

test("two checkouts started in the same instant: at most the open ones can be paid, and a double payment alerts staff", async ({ browser }) => {
  const member = await createAccount("member-race");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  // Fire both requests together: neither can see the other's session yet.
  const [one, two] = await Promise.all([
    postCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" }),
    postCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" }),
  ]);
  expect(one.status).toBe(200);
  expect(two.status).toBe(200);
  const sessions = await stub.sessionsOf(member.id);
  expect(sessions.length).toBeGreaterThanOrEqual(1);
  expect(sessions.length).toBeLessThanOrEqual(2);

  await page.goto(one.body.url!);
  await onCheckout(page);
  await payOnPage(page);
  expect((await row("applications", application.id)).status).toBe("under_review");

  if (sessions.length === 2) {
    // The portal has no database lock for this (see docs/ship/15-payments-test.md): the second
    // session is still payable at Stripe. If the member pays it too, both payments are recorded and
    // staff are told to refund one.
    await page.goto(two.body.url!);
    await onCheckout(page);
    await checkoutClick(page, "Pay");
    await page.waitForURL((url) => url.pathname === "/checkout/success");
    const payments = await paymentsOf(member.id);
    expect(payments).toHaveLength(2);
    const alerts = (await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Possible duplicate payment:"));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ status: "open", priority: "high", visible_to_member: false });
    expect(alerts[0].detail).toContain("refund the one that is not owed");
  } else {
    expect(await paymentsOf(member.id)).toHaveLength(1);
    expect((await tasksOf(member.id)).filter((t) => String(t.title).startsWith("Possible duplicate payment:"))).toHaveLength(0);
  }
  await context.close();
});

test("the same webhook delivered twice: one payment, one notice, one staff task", async ({ browser }) => {
  const member = await createAccount("member-dupe");
  const testing = await insertTestingRequest(member, { mode: "remote" });
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { testingRequestId: testing.id });
  await payOnPage(page);
  const before = { payments: await paymentsOf(member.id), notices: await noticesAfterWelcome(member.id), tasks: await tasksOf(member.id), submissions: await submissionsOf(member.id) };
  expect(before.payments).toHaveLength(1);
  expect(before.tasks).toHaveLength(1);
  expect(before.notices.map((n) => n.title).sort()).toEqual(["Exam registration payment received", "Payment received"]);

  const completed = (await stub.events(session.id)).find((e) => e.type === "checkout.session.completed")!;
  for (let i = 0; i < 3; i++) {
    const again = await stub.redeliver(completed.id);
    expect(again.delivery.status).toBe(200);
    expect(JSON.parse(again.delivery.body)).toMatchObject({ received: true, duplicate: true });
  }
  expect(await paymentsOf(member.id)).toEqual(before.payments);
  expect(await noticesAfterWelcome(member.id)).toEqual(before.notices);
  expect(await tasksOf(member.id)).toEqual(before.tasks);
  expect(await submissionsOf(member.id)).toEqual(before.submissions);

  // A NEW event for the same paid session (Stripe can emit the completion twice with different ids)
  // must not create a second payment either... it is a different event id, so the row is the guard:
  const second = await stub.emit({ type: "checkout.session.completed", session_id: session.id });
  expect(second.delivery.status).toBe(200);
  const after = await paymentsOf(member.id);
  expect(after.filter((p) => p.status === "paid").reduce((sum, p) => sum + p.amount_cents, 0), "the money is counted once").toBe(cents("testing-for-licensure-with-azbbhe-remote-proctored-exam"));
  expect(await tasksOf(member.id)).toHaveLength(1);
  await context.close();
});

test("a webhook with a bad signature is refused with 400 and records nothing; the genuine one then works", async ({ browser }) => {
  const member = await createAccount("member-badsig");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" });

  const forged = await stub.emit({ type: "checkout.session.completed", session_id: session.id, bad_signature: true });
  expect(forged.delivery.status).toBe(400);
  expect(forged.delivery.body).toContain("invalid signature");
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("applications", application.id)).status).toBe("submitted");
  expect(await noticesAfterWelcome(member.id)).toHaveLength(0);
  expect((await submissionsOf(member.id)).map((s) => s.status)).toEqual(["checkout_created"]);

  // No signature header at all, and a body that is not an event: also 400.
  const unsigned = await page.request.post("/api/stripe/webhook", { data: JSON.stringify(forged.event), headers: { "Content-Type": "application/json" } });
  expect(unsigned.status()).toBe(400);
  expect(await paymentsOf(member.id)).toHaveLength(0);

  // Stripe retries with a valid signature: recorded.
  const genuine = await stub.redeliver(forged.event.id);
  expect(genuine.delivery.status).toBe(200);
  expect(await paymentsOf(member.id)).toHaveLength(1);
  expect((await row("applications", application.id)).status).toBe("under_review");
  await context.close();
});

test("webhooks the portal does not know: an unknown session and unhandled event types never answer 500", async () => {
  const ghost = await stub.emit({ type: "unknown_session" });
  expect(ghost.delivery.status, ghost.delivery.body).toBe(200);
  const ghostId = String(ghost.event.data.object.id);
  const { data: recorded } = await db().from("payments").select("*").eq("stripe_session_id", ghostId);
  // A paid Stripe session the portal did not start (a payment link made in the Stripe dashboard,
  // say) is real money: it is recorded for Finance with no member, and nothing else changes.
  expect(recorded).toHaveLength(1);
  expect(recorded![0]).toMatchObject({ member_id: null, payment_submission_id: null, application_id: null, amount_cents: 12300, status: "paid" });
  // An unpaid ghost records nothing at all.
  const unpaid = await stub.emit({ type: "unknown_session", overrides: { payment_status: "unpaid" } });
  expect(unpaid.delivery.status).toBe(200);
  expect((await db().from("payments").select("id").eq("stripe_session_id", String(unpaid.event.data.object.id))).data).toHaveLength(0);
  // A session naming records that do not exist: accepted, staff are not asked to chase a ghost member.
  const forged = await stub.emit({ type: "unknown_session", overrides: { metadata: { form_type: "invoice", invoice_id: "00000000-0000-4000-8000-000000000000", slug: "invoice" } } });
  expect(forged.delivery.status).toBe(200);
  for (const type of ["customer.created", "payment_intent.created", "charge.succeeded", "invoice.finalized", "checkout.session.async_payment_failed", "charge.refunded", "charge.dispute.created", "customer.subscription.deleted", "invoice.payment_failed"]) {
    const other = await stub.emit({ type: "raw", event_type: type, object: { id: `obj_${RUN_ID}_${type.replace(/\W/g, "")}`, object: "thing" } });
    expect(other.delivery.status, `${type}: ${other.delivery.body}`).toBe(200);
  }
  // None of the unhandled events left a payment behind.
  expect((await db().from("payments").select("id").like("stripe_session_id", `obj_${RUN_ID}_%`)).data).toHaveLength(0);
  // Clean up the ghost rows (they belong to no account, so account cleanup would not find them).
  await db().from("payments").delete().in("stripe_session_id", [ghostId, String(forged.event.data.object.id)]);
});

test("a refund that overtakes the payment's own webhook is retried, then applied", async ({ browser }) => {
  const member = await createAccount("member-order");
  const invoice = await insertInvoice(member, `Out-of-order invoice ${RUN_ID}`, 6000);
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  // The member pays, but the completion webhook is held back.
  const held = await stub.complete(session.id, { deliver: false });
  expect(await paymentsOf(member.id)).toHaveLength(0);

  // The refund arrives first. Answering 200 would lose it for good; the app asks Stripe to retry.
  const refund = await stub.emit({ type: "charge.refunded", session_id: session.id });
  expect(refund.delivery.status, "a refund for a payment not recorded yet is retried, not dropped").toBe(500);
  expect(await paymentsOf(member.id)).toHaveLength(0);
  expect((await row("invoices", invoice.id)).status).toBe("unpaid");

  // The completion webhook arrives late.
  const late = await stub.redeliver(held.event!.id);
  expect(late.delivery.status).toBe(200);
  expect((await paymentsOf(member.id)).map((p) => p.status)).toEqual(["paid"]);
  expect((await row("invoices", invoice.id)).status).toBe("paid");

  // Stripe's retry of the refund now lands.
  const retried = await stub.redeliver(refund.event.id);
  expect(retried.delivery.status).toBe(200);
  const payments = await paymentsOf(member.id);
  expect(payments).toHaveLength(1);
  expect(payments[0]).toMatchObject({ status: "refunded", refunded_cents: 6000, amount_cents: 6000 });
  expect(await row("invoices", invoice.id)).toMatchObject({ status: "refunded", refunded_cents: 6000 });
  await context.close();
});

test("a late completion webhook after the member already returned: the success page does not invent a payment", async ({ browser }) => {
  const member = await createAccount("member-late");
  const application = await insertApplication(member, "initial", "CAC");
  const { context, page } = await signedIn(browser, member);
  const session = await openCheckout(page, { slug: FEE, applicationId: application.id, credentialLevel: "CAC" });
  const held = await stub.complete(session.id, { deliver: false });
  await page.goto(held.success_url);
  await expect(page.getByRole("heading", { name: "Payment confirmed", level: 1 })).toBeVisible();
  // The webhook has not arrived: nothing is recorded yet, and starting again is refused rather than charged twice.
  expect(await paymentsOf(member.id)).toHaveLength(0);
  await proceedOnPaymentsPage(page, FEE, { applicationId: application.id });
  await expect(page.getByText("A payment for this was just submitted and is still being confirmed.")).toBeVisible();
  expect(await stub.sessionsOf(member.id)).toHaveLength(1);
  // It arrives.
  expect((await stub.redeliver(held.event!.id)).delivery.status).toBe(200);
  expect(await paymentsOf(member.id)).toHaveLength(1);
  await page.goto("/account/applications");
  await expect(applicationCard(page, "Initial — CAC").getByText("Paid", { exact: true })).toBeVisible();
  await hydrated(page.getByRole("link", { name: "Review documents" }).first()).catch(() => {});
  await context.close();
});
