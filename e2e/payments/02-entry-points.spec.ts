/**
 * Payments ON, part 2: every place a member can press "pay" reaches checkout with the right
 * product, price and quantity. Each test starts from the portal page a member would use, lands on
 * the hosted checkout page of the Stripe stand-in, reads what would be charged, and cancels.
 *
 * COVERED lists the entry point for every catalog slug; a test fails if the catalog gains a product
 * that no entry point covers.
 */
import {
  CATALOG, KNOWN_UNPRICED, TEST_PRICE_MAP, applicationCard, cents, checkoutClick, createAccount, db, expect, expectCheckoutFor, hydrated,
  insertApplication, insertCertification, insertInvoice, insertTestingRequest, onCheckout, paymentsSuite, proceedOnPaymentsPage,
  row, signedIn, stub, submissionsOf, test, usd, RUN_ID, type Page, type TestAccount,
} from "./fixtures";

paymentsSuite();

const COVERED: Record<string, string> = {
  "initial-certification-full-application-exam-fee": "Application Status → Application + in-person exam",
  "initial-certification-full-application-exam-fee-remote-proctored-exam": "Application Status → Application + remote exam",
  "certification-certification-only-fee-already-passed-icrc-exam": "Application Status → Certification only (and added to an exam registration that seeks a credential)",
  "peer-recovery-associate-application-fee": "Application Status (PR-A) → Application fee — no test price id yet",
  "certification-renewal-2-year-credential-renewal-fee": "Application Status (renewal) → Two-year credential renewal",
  "certification-sync": "Certification Sync → Submit and pay (quantity = months in the computed plan)",
  "printed-certificate-copy": "Payments → Printed Certificate Copy",
  "icrc-reciprocity-transfer": "Requests → Transfer OUT of Arizona → Submit & Pay",
  "testing-for-licensure-with-azbbhe": "Exam Registration → Complete payment (in person)",
  "testing-for-licensure-with-azbbhe-remote-proctored-exam": "Exam Registration → Complete payment (remote)",
  "ceu-workshop-endorsement-up-to-8-contact-hours": "Application Status (CEU workshop) → Up to 8 contact hours",
  "ceu-workshop-endorsement-9-15-contact-hours": "Application Status (CEU workshop) → 9–15 contact hours",
  "ceu-workshop-endorsement-more-than-15-contact-hours": "Application Status (CEU workshop) → More than 15 contact hours",
  "annual-credential-fee-approved-ceu-providers": "Payments → Annual Credential Fee (subscription)",
};

let member: TestAccount;
let page: Page;

test.beforeAll(async ({ browser }) => {
  member = await createAccount("member-entry");
  ({ page } = await signedIn(browser, member));
});
test.afterAll(async () => { await page?.context().close(); });

test("every catalog product has a pay entry point in this file", () => {
  expect(Object.keys(COVERED).sort()).toEqual(CATALOG.map((p) => p.slug).sort());
});

/** From Application Status, follow one fee link and proceed; returns on the hosted page. */
async function payLinkFromApplicationStatus(heading: string, linkPrefix: string, slug: string, applicationId: string) {
  await page.goto("/account/applications");
  const card = applicationCard(page, heading);
  await expect(card.getByText("Not recorded")).toBeVisible();
  const link = card.getByRole("link", { name: `${linkPrefix} — $${(cents(slug) / 100).toFixed(2)}`, exact: true });
  await expect(link).toHaveAttribute("href", `/account/payments?product=${slug}&application=${applicationId}`);
  await link.click();
  await page.waitForURL((url) => url.pathname === "/account/payments");
  await proceedOnPaymentsPage(page, slug, { goto: false });
}

async function cancelBackTo(pathname: string) {
  await checkoutClick(page, "Cancel");
  await page.waitForURL((url) => url.pathname === pathname);
}

test("application fee: an initial application offers three fees, each charges its own product", async () => {
  const application = await insertApplication(member, "initial", "CAC");
  const options: Array<[string, string]> = [
    ["Application + in-person exam", "initial-certification-full-application-exam-fee"],
    ["Application + remote exam", "initial-certification-full-application-exam-fee-remote-proctored-exam"],
    ["Certification only", "certification-certification-only-fee-already-passed-icrc-exam"],
  ];
  const seen: string[] = [];
  for (const [prefix, slug] of options) {
    await payLinkFromApplicationStatus("Initial — CAC", prefix, slug, application.id);
    const session = await expectCheckoutFor(page, [{ slug }]);
    expect(session.mode).toBe("payment");
    expect(session.metadata).toMatchObject({ form_type: "application_fee", payment_type: "application_fee", application_id: application.id, slug, member_id: member.id });
    expect(session.client_reference_id).toBe(member.id);
    seen.push(session.id);
    await cancelBackTo("/account/applications");
  }
  // Choosing a different fee closes the earlier choice: only the last session can still be paid.
  expect(new Set(seen).size).toBe(3);
  expect((await stub.session(seen[0])).status).toBe("expired");
  expect((await stub.session(seen[1])).status).toBe("expired");
  expect((await stub.session(seen[2])).status).toBe("open");
  expect((await submissionsOf(member.id)).filter((s) => s.linked_record_id === application.id && s.status === "checkout_created")).toHaveLength(1);
  expect((await row("applications", application.id)).status).toBe("submitted");
  await db().from("applications").update({ status: "withdrawn" }).eq("id", application.id);
});

test("application fee: a renewal application charges the two-year renewal fee", async () => {
  const application = await insertApplication(member, "renewal", "CADAC");
  const slug = "certification-renewal-2-year-credential-renewal-fee";
  await payLinkFromApplicationStatus("Renewal — CADAC", "Two-year credential renewal", slug, application.id);
  const session = await expectCheckoutFor(page, [{ slug }]);
  expect(session.metadata).toMatchObject({ form_type: "application_fee", application_id: application.id });
  await cancelBackTo("/account/applications");
  await db().from("applications").update({ status: "withdrawn" }).eq("id", application.id);
});

test("application fee: a CEU workshop application offers the three endorsement fees", async () => {
  const application = await insertApplication(member, "ceu_workshop", null);
  await page.goto("/account/applications");
  const heading = (await page.getByRole("heading", { level: 3 }).allInnerTexts()).find((text) => /workshop/i.test(text));
  expect(heading, "the CEU workshop application is listed").toBeTruthy();
  const options: Array<[string, string]> = [
    ["Up to 8 contact hours", "ceu-workshop-endorsement-up-to-8-contact-hours"],
    ["9–15 contact hours", "ceu-workshop-endorsement-9-15-contact-hours"],
    ["More than 15 contact hours", "ceu-workshop-endorsement-more-than-15-contact-hours"],
  ];
  for (const [prefix, slug] of options) {
    await payLinkFromApplicationStatus(heading!, prefix, slug, application.id);
    const session = await expectCheckoutFor(page, [{ slug }]);
    expect(session.metadata).toMatchObject({ form_type: "application_fee", application_id: application.id, slug });
    expect(session.metadata.ceu_note, "the workshop-materials note rides along").toBeTruthy();
    await cancelBackTo("/account/applications");
  }
  await db().from("applications").update({ status: "withdrawn" }).eq("id", application.id);
});

test("application fee: a PR-A application offers its own fee — which has no test price id yet", async () => {
  // KNOWN GAP (see docs/ship/15-payments-test.md): the catalog has this product, the test price map does not.
  expect(KNOWN_UNPRICED).toContain("peer-recovery-associate-application-fee");
  expect(TEST_PRICE_MAP["peer-recovery-associate-application-fee"]).toBeUndefined();
  const application = await insertApplication(member, "initial", "PRA");
  const before = (await stub.sessionsOf(member.id)).length;
  await payLinkFromApplicationStatus("Initial — PRA", "Application fee", "peer-recovery-associate-application-fee", application.id);
  // What the member sees today: a plain sentence, no checkout, nothing charged.
  await expect(page.getByText("This item isn't available for checkout yet. Please contact ABCAC.")).toBeVisible();
  expect((await stub.sessionsOf(member.id)).length).toBe(before);
  expect((await submissionsOf(member.id)).filter((s) => s.linked_record_id === application.id)).toHaveLength(0);
  await db().from("applications").update({ status: "withdrawn" }).eq("id", application.id);
});

test("exam registration, in person: one line, the in-person testing fee", async () => {
  const request = await insertTestingRequest(member, { mode: "in_person", examCode: "ADC" });
  await page.goto("/account/testing");
  await page.locator(`a[href="/account/testing/checkout?id=${request.id}"]`).click();
  await expect(page.getByRole("heading", { name: "ADC Exam Registration", level: 1 })).toBeVisible();
  await expect(page.getByText(usd(cents("testing-for-licensure-with-azbbhe")).replace(/\.00$/, ""), { exact: true })).toBeVisible();
  const pay = page.getByRole("button", { name: "Continue to secure payment" });
  await hydrated(pay);
  await pay.click();
  const session = await expectCheckoutFor(page, [{ slug: "testing-for-licensure-with-azbbhe" }]);
  expect(session.metadata).toMatchObject({ form_type: "testing_preregistration", payment_type: "testing", testing_request_id: request.id, exam_code: "ADC", exam_mode: "in_person" });
  await cancelBackTo("/account/testing");
  await db().from("testing_requests").update({ status: "cancelled" }).eq("id", request.id);
});

test("exam registration, remote, with an ABCAC credential: remote testing fee plus the certification-only fee", async () => {
  const request = await insertTestingRequest(member, { mode: "remote", credential: "CADAC", examCode: "ADC" });
  await page.goto(`/account/testing/checkout?id=${request.id}`);
  const total = cents("testing-for-licensure-with-azbbhe-remote-proctored-exam") + cents("certification-certification-only-fee-already-passed-icrc-exam");
  await expect(page.getByText(usd(total).replace(/\.00$/, ""), { exact: true })).toBeVisible();
  const pay = page.getByRole("button", { name: "Continue to secure payment" });
  await hydrated(pay);
  await pay.click();
  const session = await expectCheckoutFor(page, [
    { slug: "testing-for-licensure-with-azbbhe-remote-proctored-exam" },
    { slug: "certification-certification-only-fee-already-passed-icrc-exam" },
  ]);
  expect(session.metadata).toMatchObject({ testing_request_id: request.id, exam_mode: "remote", credential_level: "CADAC" });
  await cancelBackTo("/account/testing");
  await db().from("testing_requests").update({ status: "cancelled" }).eq("id", request.id);
});

test("renewal invoice: Pay Now charges the invoice's own amount", async () => {
  const invoice = await insertInvoice(member, `Two-year renewal invoice ${RUN_ID}`, 15000);
  await page.goto("/account/invoices");
  const line = page.getByRole("row").filter({ hasText: invoice.invoice_number });
  await expect(line).toContainText("$150.00");
  const pay = line.getByRole("button", { name: "Pay Now" });
  await hydrated(pay);
  await pay.click();
  const session = await onCheckout(page);
  expect(session.amount_total).toBe(15000);
  expect(session.mode).toBe("payment");
  expect(session.line_items).toHaveLength(1);
  expect(session.line_items[0].quantity).toBe(1);
  expect(session.line_items[0].description).toBe(`Two-year renewal invoice ${RUN_ID}`);
  await expect(page.getByTestId("amount-total")).toHaveText("$150.00");
  expect(session.metadata).toMatchObject({ form_type: "invoice", invoice_id: invoice.id, slug: "invoice", member_id: member.id });
  await cancelBackTo("/account/invoices");
  await db().from("invoices").update({ status: "void" }).eq("id", invoice.id);
});

test("reciprocity out of Arizona: the request form saves the request and charges the transfer fee", async () => {
  await page.goto("/account/requests");
  const submit = page.getByRole("button", { name: "Submit & Pay $150" });
  await hydrated(submit);
  const form = submit.locator("xpath=ancestor::form[1]");
  const destination = `Texas Certification Board ${RUN_ID}`;
  await form.locator('input[name="credential"]').fill("CADAC");
  await form.locator('input[name="destination"]').fill(destination);
  await form.locator('input[name="boardEmail"]').fill("board@test.local");
  await submit.click();
  const session = await expectCheckoutFor(page, [{ slug: "icrc-reciprocity-transfer" }]);
  const { data: requests } = await db().from("reciprocity_requests").select("*").eq("member_id", member.id).eq("destination", destination);
  expect(requests).toHaveLength(1);
  expect(requests![0]).toMatchObject({ direction: "out_of_az", payment_status: "unpaid", fee_cents: cents("icrc-reciprocity-transfer") });
  expect(session.metadata).toMatchObject({ form_type: "reciprocity_request", payment_type: "reciprocity", reciprocity_request_id: requests![0].id });
  await cancelBackTo("/account/requests");
  // The unpaid request can be paid from its row — and goes back to the SAME session, not a second one.
  const retry = page.getByRole("button", { name: /^Pay \$150\.00 fee$/ });
  await hydrated(retry);
  await retry.click();
  expect((await onCheckout(page)).id).toBe(session.id);
  await cancelBackTo("/account/requests");
  await db().from("reciprocity_requests").update({ status: "withdrawn" }).eq("id", requests![0].id);
});

test("printed certificate copy: the Payments page charges one copy", async () => {
  await page.goto("/account/payments");
  const card = page.getByRole("button", { name: /Printed Certificate Copy/ });
  await hydrated(card);
  await card.click();
  await proceedOnPaymentsPage(page, "printed-certificate-copy", { goto: false });
  const session = await expectCheckoutFor(page, [{ slug: "printed-certificate-copy" }]);
  expect(session.mode).toBe("payment");
  expect(session.metadata).toMatchObject({ form_type: "general_payment", payment_type: "general", slug: "printed-certificate-copy" });
  expect(session.metadata.application_id).toBeUndefined();
  await cancelBackTo("/account/payments");
});

test("CEU provider annual fee: the Payments page starts a yearly subscription", async () => {
  await proceedOnPaymentsPage(page, "annual-credential-fee-approved-ceu-providers");
  const session = await expectCheckoutFor(page, [{ slug: "annual-credential-fee-approved-ceu-providers" }]);
  expect(session.mode).toBe("subscription");
  await expect(page.getByTestId("session-mode")).toContainText("subscription");
  expect(session.line_items[0].price.recurring).toMatchObject({ interval: "year" });
  await cancelBackTo("/account/payments");
});

test("products with their own workflow are not sold from the Payments page", async () => {
  await page.goto("/account/payments");
  await expect(page.getByRole("heading", { name: "Printed Certificate Copy" })).toBeVisible();
  for (const slug of ["certification-sync", "icrc-reciprocity-transfer", "testing-for-licensure-with-azbbhe", "initial-certification-full-application-exam-fee"]) {
    const name = CATALOG.find((p) => p.slug === slug)!.name;
    await expect(page.getByRole("heading", { name, exact: true }), `${slug} is not offered without its record`).toHaveCount(0);
  }
  // An application fee opened without a submitted application explains what to do instead.
  await page.goto("/account/payments?product=initial-certification-full-application-exam-fee");
  await expect(page.getByText("Submit the related form before paying this fee.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Proceed to Payment" })).toHaveCount(0);
});

test("certification sync: the fee is the computed plan — months moved × $15", async ({ browser }) => {
  const holder = await createAccount("member-syncentry");
  // Two active credentials about seven months apart: the earlier one moves forward to the later date.
  await insertCertification(holder, "CAC", `PAY-${RUN_ID}-E1`, 120);
  await insertCertification(holder, "CADAC", `PAY-${RUN_ID}-E2`, 335);
  const { context, page: syncPage } = await signedIn(browser, holder);
  await syncPage.goto("/account/certification-sync");
  const submit = syncPage.getByRole("button", { name: /^Submit (request|and pay)/ });
  await hydrated(submit);
  for (const box of await syncPage.locator('label:has-text("Expires") input[type="checkbox"]').all()) await box.check();
  const feeText = await syncPage.getByText("One-time synchronization fee").locator("xpath=following-sibling::span[1]").innerText();
  await syncPage.getByText("I request that ABCAC synchronize the selected credentials").click();
  await syncPage.getByLabel(/Electronic signature/).fill(holder.fullName);
  await expect(submit).toHaveText(`Submit and pay ${feeText}`);
  await submit.click();
  const session = await onCheckout(syncPage);
  const { data: request } = await db().from("applications").select("*").eq("member_id", holder.id).eq("app_type", "cert_sync").single();
  const plan = JSON.parse(request!.member_notes).plan as { totalMonths: number; totalFeeCents: number };
  expect(plan.totalMonths).toBeGreaterThanOrEqual(6);
  expect(plan.totalMonths).toBeLessThanOrEqual(8);
  expect(plan.totalFeeCents).toBe(plan.totalMonths * cents("certification-sync"));
  expect(feeText).toBe(`$${(plan.totalFeeCents / 100).toFixed(2)}`);
  await expectCheckoutFor(syncPage, [{ slug: "certification-sync", quantity: plan.totalMonths }]);
  expect(session.metadata).toMatchObject({ form_type: "certification_sync", payment_type: "cert_sync", sync_application_id: request!.id, sync_months: String(plan.totalMonths) });
  expect(request!.status).toBe("submitted");
  await checkoutClick(syncPage, "Cancel");
  await syncPage.waitForURL((url) => url.pathname === "/account/certification-sync");
  // Back on the page the saved request offers the same amount again.
  await expect(syncPage.getByRole("button", { name: `Pay ${feeText} securely` })).toBeVisible();
  await context.close();
});
