/**
 * Payments ON, part 6: a member who edits the request.
 * Nobody can settle an expensive record with a cheap product, pay against another member's record,
 * choose their own quantity or price, or smuggle the ids the webhook trusts into the session.
 */
import {
  cents, createAccount, db, expect, insertApplication, insertInvoice, insertReciprocity, insertTestingRequest, openCheckout, payOnPage,
  payerForm, paymentsOf, paymentsSuite, postCheckout, row, signedIn, stub, submissionsOf, test, RUN_ID, type Page, type TestAccount,
} from "./fixtures";

paymentsSuite();

let attacker: TestAccount;
let victim: TestAccount;
let page: Page;
let victimRecords: { application: Record<string, any>; invoice: Record<string, any>; testing: Record<string, any>; reciprocity: Record<string, any>; sync: Record<string, any> };

test.beforeAll(async ({ browser }) => {
  attacker = await createAccount("member-attacker");
  victim = await createAccount("member-victim");
  ({ page } = await signedIn(browser, attacker));
  const sync = (await db().from("applications").insert({ member_id: victim.id, app_type: "cert_sync", cert_type: "CAC,CADAC", status: "submitted", submitted_at: new Date().toISOString(), member_notes: JSON.stringify({ plan: { totalMonths: 4, totalFeeCents: 6000, items: [] } }) }).select("*").single()).data!;
  victimRecords = {
    application: await insertApplication(victim, "initial", "CAC"),
    invoice: await insertInvoice(victim, `Victim invoice ${RUN_ID}`, 15000),
    testing: await insertTestingRequest(victim, { mode: "in_person" }),
    reciprocity: await insertReciprocity(victim, `Victim Board ${RUN_ID}`),
    sync,
  };
});
test.afterAll(async () => { await page?.context().close(); });

async function expectNothingStarted(before: number) {
  expect((await stub.sessionsOf(attacker.id)).length, "no checkout session was created").toBe(before);
}

test("signed out: checkout is refused", async ({ request }) => {
  const general = await request.post("/api/stripe/checkout", { data: { slug: "printed-certificate-copy", paymentForm: payerForm(attacker) } });
  expect(general.status()).toBe(401);
  const invoice = await request.post("/api/stripe/invoice-checkout", { data: { invoice_id: victimRecords.invoice.id } });
  expect(invoice.status()).toBe(401);
  const portal = await request.get("/api/stripe/portal", { maxRedirects: 0 });
  expect([302, 303, 307, 401]).toContain(portal.status());
});

test("an application cannot be settled with an unrelated cheap product", async () => {
  const application = await insertApplication(attacker, "initial", "CAC");
  const before = (await stub.sessionsOf(attacker.id)).length;
  const cheap = await postCheckout(page, { slug: "printed-certificate-copy", applicationId: application.id, paymentForm: payerForm(attacker) });
  expect(cheap.status).toBe(409);
  expect(cheap.body).toMatchObject({ error: "application_not_applicable", message: "This product is not an application fee, so it cannot be paid against an application." });
  // A real application fee, but for another kind of application.
  const wrongType = await postCheckout(page, { slug: "certification-renewal-2-year-credential-renewal-fee", applicationId: application.id, credentialLevel: "CAC" });
  expect(wrongType.status).toBe(409);
  expect(wrongType.body.error).toBe("application_type_mismatch");
  // The PR-A flat fee against a CAC application (same type, wrong credential).
  const wrongCredential = await postCheckout(page, { slug: "peer-recovery-associate-application-fee", applicationId: application.id, credentialLevel: "CAC" });
  expect(wrongCredential.status).toBe(409);
  expect(wrongCredential.body.error).toBe("application_product_mismatch");
  // An application fee with no application at all.
  const noApplication = await postCheckout(page, { slug: "initial-certification-full-application-exam-fee", credentialLevel: "CAC", paymentForm: payerForm(attacker) });
  expect(noApplication.status).toBe(409);
  expect(noApplication.body.error).toBe("application_required");
  // An application that is not open for payment.
  const draft = await insertApplication(attacker, "initial", "CCS", "draft");
  const notPayable = await postCheckout(page, { slug: "initial-certification-full-application-exam-fee", applicationId: draft.id, credentialLevel: "CCS" });
  expect(notPayable.status).toBe(409);
  expect(notPayable.body.error).toBe("application_not_payable");
  await expectNothingStarted(before);
  expect(await submissionsOf(attacker.id)).toHaveLength(0);
  expect((await row("applications", application.id)).status).toBe("submitted");
});

test("another member's application, invoice, exam registration, reciprocity or sync request is refused", async () => {
  const before = (await stub.sessionsOf(attacker.id)).length;
  const application = await postCheckout(page, { slug: "initial-certification-full-application-exam-fee", applicationId: victimRecords.application.id, credentialLevel: "CAC" });
  expect(application.status).toBe(404);
  expect(application.body.error).toBe("application_not_found");
  const invoice = await postCheckout(page, { invoice_id: victimRecords.invoice.id }, "/api/stripe/invoice-checkout");
  expect(invoice.status).toBe(403);
  const testing = await postCheckout(page, { testingRequestId: victimRecords.testing.id });
  expect(testing.status).toBe(404);
  expect(testing.body.error).toBe("testing_request_not_found");
  const reciprocity = await postCheckout(page, { slug: "icrc-reciprocity-transfer", reciprocityRequestId: victimRecords.reciprocity.id });
  expect(reciprocity.status).toBe(404);
  const sync = await postCheckout(page, { slug: "certification-sync", syncApplicationId: victimRecords.sync.id, quantity: 1 });
  expect(sync.status).toBe(404);
  // An id that does not exist reads the same as one that belongs to someone else.
  const missing = await postCheckout(page, { invoice_id: "00000000-0000-4000-8000-000000000000" }, "/api/stripe/invoice-checkout");
  expect(missing.status).toBe(404);
  // The victim's pages are not reachable either.
  await page.goto(`/account/testing/checkout?id=${victimRecords.testing.id}`);
  await page.waitForURL((url) => url.pathname === "/account/testing");
  await page.goto(`/account/payments?product=initial-certification-full-application-exam-fee&application=${victimRecords.application.id}`);
  await expect(page.getByText("Submit the related form before paying this fee.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Proceed to Payment" })).toHaveCount(0);
  await expectNothingStarted(before);
});

test("ids smuggled in as metadata are dropped: paying $25 settles nothing that belongs to anyone", async () => {
  const session = await openCheckout(page, {
    slug: "printed-certificate-copy",
    paymentForm: payerForm(attacker),
    metadata: {
      invoice_id: victimRecords.invoice.id, form_type: "invoice", payment_type: "application_fee", application_id: victimRecords.application.id,
      testing_request_id: victimRecords.testing.id, reciprocity_request_id: victimRecords.reciprocity.id, member_id: victim.id,
      linked_record_type: "invoices", linked_record_id: victimRecords.invoice.id, payment_submission_id: "00000000-0000-4000-8000-000000000000",
      slug: "initial-certification-full-application-exam-fee", product_name: "Something else", note_for_staff: "x".repeat(900),
    },
  });
  expect(session.amount_total).toBe(cents("printed-certificate-copy"));
  expect(session.client_reference_id).toBe(attacker.id);
  expect(session.metadata).toMatchObject({ form_type: "general_payment", payment_type: "general", slug: "printed-certificate-copy", member_id: attacker.id, product_name: "Printed Certificate Copy" });
  for (const key of ["invoice_id", "application_id", "testing_request_id", "reciprocity_request_id", "linked_record_id", "linked_record_type"]) {
    expect(session.metadata[key], `${key} is not forwarded`).toBeUndefined();
  }
  // Harmless extra metadata is kept, shortened to what Stripe accepts.
  expect(session.metadata.note_for_staff.length).toBeLessThanOrEqual(500);
  await payOnPage(page);
  const payments = await paymentsOf(attacker.id);
  expect(payments).toHaveLength(1);
  expect(payments[0]).toMatchObject({ slug: "printed-certificate-copy", amount_cents: 2500, application_id: null, member_id: attacker.id });
  expect(await paymentsOf(victim.id)).toHaveLength(0);
  expect((await row("invoices", victimRecords.invoice.id)).status).toBe("unpaid");
  expect((await row("applications", victimRecords.application.id)).status).toBe("submitted");
  expect(await row("testing_requests", victimRecords.testing.id)).toMatchObject({ status: "awaiting_payment", payment_status: "unpaid" });
  expect((await row("reciprocity_requests", victimRecords.reciprocity.id)).payment_status).toBe("unpaid");
});

test("workflow products cannot be bought without their record, and unknown products do not exist", async () => {
  const before = (await stub.sessionsOf(attacker.id)).length;
  for (const slug of ["certification-sync", "icrc-reciprocity-transfer", "testing-for-licensure-with-azbbhe", "testing-for-licensure-with-azbbhe-remote-proctored-exam"]) {
    const answer = await postCheckout(page, { slug, quantity: 1, paymentForm: payerForm(attacker) });
    expect(answer.status, slug).toBe(409);
    expect(answer.body.error).toBe("workflow_required");
  }
  expect((await postCheckout(page, { slug: "no-such-product", paymentForm: payerForm(attacker) })).status).toBe(404);
  expect((await postCheckout(page, { paymentForm: payerForm(attacker) })).status).toBe(400);
  // A sync id with a different product.
  const sync = (await db().from("applications").insert({ member_id: attacker.id, app_type: "cert_sync", status: "submitted", submitted_at: new Date().toISOString(), member_notes: JSON.stringify({ plan: { totalMonths: 5, totalFeeCents: 7500, items: [] } }) }).select("*").single()).data!;
  const wrongProduct = await postCheckout(page, { slug: "printed-certificate-copy", syncApplicationId: sync.id, paymentForm: payerForm(attacker) });
  expect(wrongProduct.status).toBe(400);
  expect(wrongProduct.body.error).toBe("invalid_sync_product");
  await expectNothingStarted(before);

  // Quantity is the server's: the stored plan says 5 months, the browser says 1 (or 500).
  const honest = await openCheckout(page, { slug: "certification-sync", syncApplicationId: sync.id, quantity: 1 });
  expect(honest.line_items[0].quantity).toBe(5);
  expect(honest.amount_total).toBe(5 * cents("certification-sync"));
  const greedy = await postCheckout(page, { slug: "certification-sync", syncApplicationId: sync.id, quantity: 500 });
  expect(greedy.status).toBe(200);
  expect(greedy.body.url, "the same open session, not a new one").toBe(honest.url_for_test);
  // Other products are always quantity 1, whatever is sent.
  const many = await openCheckout(page, { slug: "printed-certificate-copy", quantity: 40, paymentForm: payerForm(attacker) });
  expect(many.line_items.map((line) => line.quantity)).toEqual([1]);
  expect(many.amount_total).toBe(2500);
});

test("an invoice's amount comes from the invoice, and a closed or refunded invoice cannot be paid", async () => {
  const invoice = await insertInvoice(attacker, `Attacker invoice ${RUN_ID}`, 15000);
  const session = await openCheckout(page, { invoice_id: invoice.id, amount_cents: 100, amount: 1, slug: "printed-certificate-copy" }, "/api/stripe/invoice-checkout");
  expect(session.amount_total).toBe(15000);
  // Staff change the amount while the checkout is open: the stale session is closed and a new one charges the new amount.
  await db().from("invoices").update({ amount_cents: 17500 }).eq("id", invoice.id);
  const updated = await openCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
  expect(updated.id).not.toBe(session.id);
  expect(updated.amount_total).toBe(17500);
  expect((await stub.session(session.id)).status).toBe("expired");
  for (const status of ["void", "refunded", "disputed"]) {
    await db().from("invoices").update({ status }).eq("id", invoice.id);
    const answer = await postCheckout(page, { invoice_id: invoice.id }, "/api/stripe/invoice-checkout");
    expect(answer.status, status).toBe(409);
    expect(answer.body.error).toBe("invoice_not_payable");
  }
});

test("the stand-in saw only well-formed requests from the app", async () => {
  // Every /v1 call the app made during this run so far was accepted, except the lookups it expects to miss.
  const rejected = (await stub.requests()).filter((r) => r.status >= 400 && !(r.method === "GET" && r.status === 404));
  expect(rejected.map((r) => `${r.method} ${r.path} → ${r.status} ${r.error?.message ?? ""}`)).toEqual([]);
});
