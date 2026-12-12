/**
 * Journey 9 — ABCAC staff work the queues the member journeys filled:
 * account approval, application review, CEU review, an offline payment on the
 * holder's invoice, renewal approval, the three member requests, a message to
 * a member, member search, CSV exports, and the controls only a superadmin has.
 *
 * Runs after journeys 1, 3, 4, 5, 7 and 8 (see playwright.config.ts) and finds
 * their records by the run-unique names in fixtures/run-data.ts. Tests run in
 * order, but each one stands alone: a failure in one does not stop the rest.
 */
import type { Browser } from "playwright/test";
import { accounts, seed, type Role } from "../fixtures/accounts";
import { authStatePath, BASE_URL } from "../fixtures/env";
import { MAILPIT_URL } from "../fixtures/mail";
import { runData, signupAccount } from "../fixtures/run-data";
import { acceptDialogs, adminMenu, cardOf, expect, hydrated, login, optionValueByText, paymentsPausedNotice, submitLogin, test, type Locator, type Page } from "../fixtures/test";

const { holder, applicant, candidate, pending, staff, superadmin } = accounts;
const { ceu, nameChange, verification, reciprocity, staffInvoice, staffMessage, memberMessage } = runData;

/** Set E2E_SKIP_RENEWAL_APPROVAL=true to stop before "Confirm renewal" (it moves the seeded credential's expiration date). */
const SKIP_RENEWAL_APPROVAL = process.env.E2E_SKIP_RENEWAL_APPROVAL === "true";

/** Open a second browser signed in as another seeded account, run `work`, close it. */
async function as<T>(browser: Browser, role: Role, work: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: authStatePath(role), timezoneId: "America/Phoenix", viewport: { width: 1440, height: 900 } });
  try {
    return await work(await context.newPage());
  } finally {
    await context.close();
  }
}

function note(description: string): void {
  test.info().annotations.push({ type: "note", description });
}

/** "16 / 40" → 16. */
async function approvedCeuTotal(page: Page): Promise<number> {
  await page.goto("/account/ceus");
  const value = page.getByText("Total Completed", { exact: true }).first().locator("xpath=following-sibling::div[1]");
  return parseFloat((await value.innerText()).trim());
}

/** Days left on the holder's seeded credential, from /account/renewals (null if it is not shown as a day count). */
async function holderDaysLeft(page: Page): Promise<number | null> {
  await page.goto("/account/renewals");
  const row = page.getByRole("row").filter({ hasText: seed.holder.certNumber });
  if ((await row.count()) === 0) return null;
  const match = /^(\d+)d$/.exec((await row.first().getByRole("cell").nth(3).innerText()).trim());
  return match ? Number(match[1]) : null;
}

/** Fill and submit the "Record offline payment" form that opens inside `scope`. */
/** Records a check against whatever `scope` shows, and returns the amount recorded (as typed, e.g. "275.00"). */
async function recordOfflinePayment(scope: Locator, options: { amount?: string; reference: string }): Promise<string> {
  const open = scope.getByRole("button", { name: "Record offline payment" });
  await hydrated(open);
  await open.click();
  const amount = scope.getByLabel("Amount (USD)");
  if (options.amount && (await amount.inputValue()) === "") await amount.fill(options.amount);
  await expect(amount).not.toHaveValue("");
  const recorded = Number(await amount.inputValue()).toFixed(2);
  await scope.getByLabel("Method").selectOption("check");
  await scope.getByLabel("Check / reference # (optional)").fill(options.reference);
  await expect(scope.getByLabel("Date received")).not.toHaveValue("");
  await scope.getByLabel(/^Staff note/).fill("Recorded by the end-to-end suite.");
  await expect(scope.getByText("Marks this item paid, notifies the member, and adds the payment to Finance.")).toBeVisible();
  await scope.getByRole("button", { name: "Record payment" }).click();
  // The form closes; the page then refreshes and the row redraws as paid.
  await expect(scope.getByRole("button", { name: "Record payment" })).toHaveCount(0, { timeout: 30_000 });
  return recorded;
}

test.describe.configure({ mode: "default" });

test("staff sign in and reach the dashboard", async ({ browser }) => {
  // A real sign-in (the other tests reuse the saved session).
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  try {
    await login(page, staff);
    // Staff land on the member portal like everyone else, with a way into the console.
    await expect(page).toHaveURL(/\/account$/);
    await page.getByRole("link", { name: "Admin Console" }).first().click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { name: "Command center", level: 1 })).toBeVisible();
    const menu = adminMenu(page);
    for (const item of ["Dashboard", "Account Approvals", "CEU Review", "Applications", "Requests", "Members", "Messaging", "Invoices", "Search", "Reports", "Renewals"]) {
      await expect(menu.getByRole("link", { name: item, exact: false }).first()).toBeVisible();
    }
    // The sidebar names the signed-in person and their role.
    await expect(page.getByText(staff.fullName).first()).toBeVisible();
    await expect(page.getByText("Admin", { exact: true }).first()).toBeVisible();
  } finally {
    await context.close();
  }
});

test("staff approve the pending account", async ({ page, browser }) => {
  const dialogs = acceptDialogs(page);
  await page.goto("/admin/approvals");
  await expect(page.getByRole("heading", { name: "Account Approvals", level: 1 })).toBeVisible();

  // Prefer the account journey 1 registered in this run; fall back to the seeded one.
  let target = { email: signupAccount.email, password: signupAccount.password, firstName: signupAccount.firstName, fullName: signupAccount.fullName, seeded: false };
  if (MAILPIT_URL) {
    // Journey 1 confirmed its email through the mail catcher, so its account must be waiting here.
    await expect(page.getByRole("row").filter({ hasText: target.email })).toHaveCount(1);
  } else if ((await page.getByRole("row").filter({ hasText: target.email }).count()) === 0) {
    target = { email: pending.email, password: pending.password, firstName: pending.firstName, fullName: pending.fullName, seeded: true };
    note("The mail catcher is off, so this run's signup account could not confirm its email and is not in the approval queue; approving the seeded pending account instead. Reseed before the next run.");
  }
  const row = page.getByRole("row").filter({ hasText: target.email });
  test.skip((await row.count()) === 0, "No account is awaiting approval: the seeded pending account was approved by an earlier run. Reseed to run this step.");

  await expect(row.getByRole("link", { name: target.fullName })).toBeVisible();
  await expect(row.getByRole("button", { name: "Reject" })).toBeVisible();
  const approve = row.getByRole("button", { name: "Approve" });
  await hydrated(approve);
  await approve.click();

  // The account leaves the queue…
  await expect(page.getByRole("row").filter({ hasText: target.email })).toHaveCount(0, { timeout: 30_000 });
  expect(dialogs.filter((message) => /failed|not authorized|expired/i.test(message))).toEqual([]);

  // …shows as approved in Members…
  await page.goto(`/admin/members?q=${encodeURIComponent(target.email)}`);
  const memberRow = page.getByRole("row").filter({ hasText: target.email });
  await expect(memberRow.getByText("approved", { exact: true })).toBeVisible();
  // An approved account no longer offers "Approve"; it can be deactivated.
  await expect(memberRow.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(memberRow.getByRole("button", { name: "Deactivate" })).toBeVisible();

  // …and the member now gets the full portal instead of the onboarding gate.
  const signedOut = { cookies: [], origins: [] };
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: signedOut });
  const memberPage = await context.newPage();
  try {
    await login(memberPage, { role: "pending", lastName: "", ...target });
    await memberPage.goto("/account/profile");
    await expect(memberPage).toHaveURL(/\/account\/profile$/);
    await expect(memberPage.getByRole("heading", { name: "Profile & Settings", level: 1 })).toBeVisible();
    await expect(memberPage.getByText(/awaiting ABCAC approval/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("staff review the application: a rejection needs a note, then approve it", async ({ page, browser }) => {
  await page.goto(`/admin/applications?q=${encodeURIComponent(applicant.lastName)}`);
  await expect(page.getByRole("heading", { name: "Applications", level: 1 })).toBeVisible();

  // This run's packet (journey 3) carries the run-unique file name; if journey 3 reused an
  // in-flight packet from an earlier run, take the applicant's newest undecided initial application.
  let row = page.getByRole("row").filter({ hasText: applicant.fullName }).filter({ hasText: runData.applicationPacketFile });
  if ((await row.count()) === 0) {
    row = page.getByRole("row").filter({ hasText: applicant.fullName }).filter({ hasText: /initial/i }).filter({ has: page.locator('select[aria-label="Application status"]') });
    note("This run's packet file was not found in the list; reviewing the applicant's newest initial application.");
  }
  await expect(row.first()).toBeVisible();
  await expect(row.first()).toContainText(/Paper/);
  await row.first().getByRole("link", { name: applicant.fullName }).click();
  await expect(page).toHaveURL(/\/admin\/applications\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Uploaded paper packet" })).toBeVisible();

  const decision = cardOf(page.getByRole("heading", { name: "Decision" }));
  const status = decision.getByLabel("Status");
  const noteField = decision.getByLabel(/^Note to the member/);
  const save = decision.getByRole("button", { name: "Save decision" });
  await hydrated(save);

  const current = await status.inputValue();
  test.skip(current === "approved", "The applicant's newest initial application was already approved by an earlier run and journey 3 did not file a new one.");

  // The fee has not been recorded, and with online payment off staff can record it here.
  await expect(page.getByRole("button", { name: "Record offline payment" }).first()).toBeVisible();

  // "Not approved" without a note is refused.
  await status.selectOption("rejected");
  await expect(decision.getByText("Note to the member (required)")).toBeVisible();
  await noteField.fill("");
  await save.click();
  await expect(decision.getByRole("alert")).toHaveText("Write a note telling the member why the application was not approved.");
  await expect(decision.getByText("Saved.")).toHaveCount(0);

  // Take it into review…
  await status.selectOption("under_review");
  await expect(decision.getByText("Note to the member (optional)")).toBeVisible();
  if (current !== "under_review") {
    await save.click();
    await expect(decision.getByText("Saved.")).toBeVisible({ timeout: 30_000 });
    await expect(decision.getByRole("alert")).toHaveCount(0);
  }

  // …record the fee that arrived by check…
  const feeButton = page.getByRole("button", { name: "Record offline payment" });
  if ((await feeButton.count()) > 0) {
    // The button is replaced by the form when it opens, so the form is found from the page, not from the button.
    await recordOfflinePayment(page.getByRole("main"), { amount: "150.00", reference: `${staffInvoice.reference}-APP` });
    await expect(page.getByRole("button", { name: "Record offline payment" })).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText(/^Fee paid · /)).toBeVisible();
  }

  // …and approve, with a note the member will read.
  const approvalNote = `Approved by the end-to-end suite (${runData.applicationPacketFile}).`;
  await status.selectOption("approved");
  await noteField.fill(approvalNote);
  await save.click();
  await expect(decision.getByText("Saved.")).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(cardOf(page.getByRole("heading", { name: "Decision" })).getByLabel("Status")).toHaveValue("approved");

  // The applicant sees the decision and the note.
  await as(browser, "applicant", async (member) => {
    await member.goto("/account/applications");
    const card = cardOf(member.getByText(approvalNote).first());
    await expect(card).toBeVisible();
    await expect(card).toContainText(/Initial — CAC/);
    await expect(card.getByText("Approved", { exact: true }).first()).toBeVisible();
    // The fee staff recorded by check shows as paid.
    await expect(card.getByText("Paid", { exact: true })).toBeVisible();
    await expect(card.getByText("Not recorded")).toHaveCount(0);
    // A decided application is no longer waiting on a payment.
    await expect(paymentsPausedNotice(card)).toHaveCount(0);
  });
});

test("staff approve the CEU and the holder's approved total goes up", async ({ page, browser }) => {
  const before = await as(browser, "holder", async (member) => ({ total: await approvedCeuTotal(member), daysLeft: await holderDaysLeft(member) }));

  acceptDialogs(page, "");
  await page.goto("/admin/ceus");
  await expect(page.getByRole("heading", { name: "CEU Review", level: 1 })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: ceu.course });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(holder.fullName);
  await expect(row).toContainText(ceu.provider);
  await expect(row).toContainText(ceu.category);
  await expect(row.getByText("pending", { exact: true })).toBeVisible();
  // The certificate the member uploaded is attached.
  await expect(row.getByRole("button", { name: "View" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Reject" })).toBeVisible();

  const approve = row.getByRole("button", { name: "Approve" });
  await hydrated(approve);
  await approve.click();
  await expect(page.getByRole("row").filter({ hasText: ceu.course }).getByRole("button", { name: "Approve" })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole("row").filter({ hasText: ceu.course }).getByText("approved", { exact: true })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: ceu.course }).getByRole("button", { name: "Reopen" })).toBeVisible();

  await as(browser, "holder", async (member) => {
    const after = await approvedCeuTotal(member);
    const memberRow = member.getByRole("row").filter({ hasText: ceu.course });
    await expect(memberRow).toHaveCount(1);
    await expect(memberRow.getByRole("cell", { name: "approved", exact: true })).toBeVisible();
    // An approved entry can no longer be edited by the member.
    await expect(memberRow.getByRole("button", { name: "Edit" })).toHaveCount(0);
    // The credential's cycle is the seeded one (not yet renewed by an earlier run), so the
    // course date falls inside it and the approved total rises by exactly the hours logged.
    const seededCycle = before.daysLeft !== null && before.daysLeft < 200;
    if (seededCycle) expect(after).toBeCloseTo(before.total + Number(ceu.hours), 5);
    else {
      expect(after).toBeGreaterThanOrEqual(before.total);
      note("The holder's credential was already renewed by an earlier run, so the exact CEU total was not checked. Reseed to check it.");
    }
  });
});

test("staff record an offline payment on the holder's unpaid invoice and it shows paid", async ({ page, browser }) => {
  await page.goto("/admin/invoices");
  await expect(page.getByRole("heading", { name: "Invoices & Receipts", level: 1 })).toBeVisible();

  // The seeded invoice is unpaid and offers the offline-payment form (it is left unpaid so
  // the member journeys can be re-run; the payment is recorded on an invoice created here).
  const seededRow = page.getByRole("row").filter({ hasText: seed.holder.invoiceNumber });
  await expect(seededRow.getByText("Unpaid", { exact: true })).toBeVisible();
  await expect(seededRow.getByRole("button", { name: "Record offline payment" })).toBeVisible();

  // Issue the holder a renewal invoice.
  const create = page.getByRole("button", { name: "Create Invoice" });
  await hydrated(create);
  const form = create.locator("xpath=ancestor::form[1]");
  const memberSelect = form.getByLabel("Member");
  await memberSelect.selectOption(await optionValueByText(memberSelect, `(${holder.email})`));
  await form.getByLabel("Description").fill(staffInvoice.description);
  await form.getByLabel("Amount (USD)").fill(staffInvoice.amount);
  await create.click();
  await expect(form.getByRole("status")).toHaveText(/^Invoice \S+ created\.$|^Invoice created\.$/, { timeout: 30_000 });

  const row = page.getByRole("row").filter({ hasText: staffInvoice.description });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(holder.fullName);
  await expect(row).toContainText("$150.00");
  await expect(row.getByText("Unpaid", { exact: true })).toBeVisible();
  const invoiceNumber = (await row.getByRole("cell").first().innerText()).trim();

  // While it is unpaid the member is told how to pay it — no card button.
  await as(browser, "holder", async (member) => {
    await member.goto("/account/invoices");
    const memberRow = member.getByRole("row").filter({ hasText: staffInvoice.description });
    await expect(memberRow).toHaveCount(1);
    await expect(paymentsPausedNotice(memberRow)).toBeVisible();
    await expect(memberRow.getByRole("button", { name: "Pay Now" })).toHaveCount(0);
  });

  // The check arrives: record it. The amount is fixed to the invoice amount.
  await row.getByRole("button", { name: "Record offline payment" }).click();
  await expect(row.getByLabel("Amount (USD)")).toHaveValue("150.00");
  await expect(row.getByLabel("Amount (USD)")).toHaveAttribute("readonly", "");
  await row.getByRole("button", { name: "Cancel" }).click();
  await recordOfflinePayment(row, { reference: staffInvoice.reference });

  const paidRow = page.getByRole("row").filter({ hasText: staffInvoice.description });
  await expect(paidRow.getByRole("button", { name: "Download Receipt" })).toBeVisible({ timeout: 30_000 });
  await expect(paidRow.getByText("Paid", { exact: true })).toBeVisible();
  await expect(paidRow.getByText("Unpaid", { exact: true })).toHaveCount(0);
  await expect(paidRow.getByRole("button", { name: "Record offline payment" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: staffInvoice.description }).getByRole("button", { name: "Download Receipt" })).toBeVisible();

  // Finance lists the payment.
  await page.goto("/admin/finance");
  await expect(page.getByRole("heading", { name: "Financial Report", level: 1 })).toBeVisible();
  // An offline payment is listed under the invoice's description, typed "Invoice", paid by "Check #<reference>".
  const financeRow = page.getByRole("row").filter({ hasText: staffInvoice.description }).filter({ hasText: holder.email });
  await expect(financeRow).toHaveCount(1);
  await expect(financeRow).toContainText(`Check #${staffInvoice.reference}`);
  await expect(financeRow).toContainText("$150.00");
  await expect(financeRow.getByText("Paid", { exact: true })).toBeVisible();
  // The "Paid by" filter finds it under offline payments.
  await page.getByLabel("Paid by").selectOption({ label: "Offline (check, money order, cash)" });
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("row").filter({ hasText: staffInvoice.description }).filter({ hasText: holder.email })).toHaveCount(1);
  await page.getByLabel("Paid by").selectOption({ label: "Card (Stripe)" });
  await page.getByRole("button", { name: "Apply" }).click();
  // (The description still appears in the unfiltered "Revenue by product" table below, without the payer.)
  await expect(page.getByRole("row").filter({ hasText: staffInvoice.description }).filter({ hasText: holder.email })).toHaveCount(0);
  // No card payment exists on this stack (Stripe is not configured).
  await expect(page.getByRole("cell", { name: "No payments match this search." })).toBeVisible();

  // The member sees it paid, by check, with a receipt; the seeded invoice is still due.
  await as(browser, "holder", async (member) => {
    await member.goto("/account/invoices");
    const memberRow = member.getByRole("row").filter({ hasText: staffInvoice.description }).first();
    await expect(memberRow).toContainText(new RegExp(`Paid [A-Z][a-z]{2} \\d{1,2}, \\d{4} · by check #${staffInvoice.reference}`));
    await expect(memberRow.getByRole("button", { name: "Download Receipt" })).toBeVisible();
    await expect(paymentsPausedNotice(memberRow)).toHaveCount(0);
    await expect(paymentsPausedNotice(member.getByRole("row").filter({ hasText: seed.holder.invoiceNumber }))).toBeVisible();
  });
});

test("staff approve the holder's renewal", async ({ page, browser }) => {
  await page.goto(`/admin/renewals?q=${encodeURIComponent(holder.lastName)}`);
  await expect(page.getByRole("heading", { name: "Renewals Pipeline", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Expiring CSV" })).toHaveAttribute("href", "/api/admin/export/expiring");

  const row = page.getByRole("row").filter({ hasText: seed.holder.certNumber });
  const open = row.getByRole("button", { name: "Approve renewal" });
  if ((await row.count()) === 0 || (await open.count()) === 0) {
    test.skip(true, "The holder's credential is not awaiting renewal approval: an earlier run already renewed it. Reseed to run this step.");
  }
  await expect(row).toContainText(holder.fullName);
  await expect(row).toContainText(seed.holder.certType);
  await expect(row).toContainText(/Requirement met|Not complete|No schedule set/);

  await hydrated(open);
  await open.click();
  await expect(row.getByText(`Approve renewal — ${seed.holder.certType} #${seed.holder.certNumber}`)).toBeVisible();
  const summary = (await row.getByText(/expiration date moves from/).innerText()).replace(/\s+/g, " ");
  const cycleMonths = Number(/\((\d+)-month renewal cycle\)/.exec(summary)?.[1] ?? "0");
  expect(cycleMonths).toBeGreaterThan(0);

  // The $150 invoice staff marked paid in the previous test has "renewal" in its description, so
  // the pipeline credits it to this credential's current cycle: the row is "Paid — processing",
  // names the invoice, and the approval rests on that fee (no "approve without a fee" override).
  await expect(row).toContainText("Paid — processing");
  await expect(row).toContainText(new RegExp(`Paid \\$150\\.00.* · Invoice \\S+ — ${staffInvoice.description}`));
  await expect(row.getByText(/^Renewal fee on file: \$150\.00 paid [A-Z][a-z]{2} \d{1,2}, \d{4}\.$/)).toBeVisible();
  await expect(row.getByRole("checkbox", { name: "Approve without a recorded renewal fee" })).toHaveCount(0);
  // The holder is short of the 40 hours; staff are told, and the decision stays theirs.
  await expect(row.getByText(/^Continuing education is not complete: \d+(\.\d+)? more hours needed \(\d+(\.\d+)? of 40 approved\)\. Approving does not check this for you\.$/)).toBeVisible();

  if (SKIP_RENEWAL_APPROVAL) {
    await row.getByRole("button", { name: "Cancel" }).click();
    note("E2E_SKIP_RENEWAL_APPROVAL=true: stopped before confirming the renewal.");
    return;
  }
  const daysBefore = await as(browser, "holder", holderDaysLeft);

  await row.getByRole("button", { name: "Confirm renewal" }).click();
  // The form is replaced by "Renewed…" and then the list refreshes (the credential may leave the default view).
  await expect(page.getByRole("button", { name: "Confirm renewal" })).toHaveCount(0, { timeout: 30_000 });
  // While the approval is being saved the button reads "Saving…", so the line above is true at once.
  // Wait for the form itself to go, or the next page load can come before the renewal is stored.
  await expect(page.getByRole("button", { name: "Saving…" })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(`Approve renewal — ${seed.holder.certType} #${seed.holder.certNumber}`)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole("alert").filter({ hasText: /could not be saved|No renewal fee|Give the reason/ })).toHaveCount(0);
  await page.goto(`/admin/renewals?q=${encodeURIComponent(holder.lastName)}`);
  await expect(page.getByRole("row").filter({ hasText: seed.holder.certNumber }).getByRole("button", { name: "Approve renewal" })).toHaveCount(0);

  // The member's expiration date moved out by one cycle.
  await as(browser, "holder", async (member) => {
    const daysAfter = await holderDaysLeft(member);
    if (daysBefore !== null && daysAfter !== null) expect(daysAfter - daysBefore).toBeGreaterThanOrEqual(cycleMonths * 28);
    else note("Days left were not shown as a day count before/after; the new expiration was not compared.");
    await member.goto("/account/certifications");
    await expect(member.getByRole("listitem").filter({ hasText: seed.holder.certNumber }).getByRole("button", { name: "Certificate PDF" })).toBeVisible();
  });
});

test("staff decide the name change, verification and reciprocity requests", async ({ page, browser }) => {
  const dialogs = acceptDialogs(page, "Denied by the end-to-end suite: test request.");
  await page.goto("/admin/requests");
  await expect(page.getByRole("heading", { name: "Member Requests", level: 1 })).toBeVisible();
  for (const heading of ["Name Change Requests", "Verification Requests", "Reciprocity Requests"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }

  // Name change: denied (approving would rename the seeded holder). Staff give a reason in a prompt.
  const nameRow = () => page.getByRole("row").filter({ hasText: nameChange.newName });
  await expect(nameRow()).toHaveCount(1);
  await expect(nameRow()).toContainText(holder.fullName);
  await expect(nameRow()).toContainText("Marriage");
  await expect(nameRow().getByRole("button", { name: "View" })).toBeVisible();
  await expect(nameRow().getByRole("button", { name: "Approve" })).toBeVisible();
  const deny = nameRow().getByRole("button", { name: "Deny" });
  await hydrated(deny);
  await deny.click();
  await expect(nameRow().getByRole("button", { name: "Deny" })).toHaveCount(0, { timeout: 30_000 });
  await expect(nameRow().getByText("rejected", { exact: true })).toBeVisible();
  await expect(nameRow()).toContainText("Note to member: Denied by the end-to-end suite: test request.");
  await expect(nameRow().getByRole("button", { name: "Reopen" })).toBeVisible();
  expect(dialogs.some((message) => message.startsWith("prompt: Reason for the denial"))).toBe(true);

  // Verification: marked Verified.
  const verifyRow = () => page.getByRole("row").filter({ hasText: verification.purpose });
  await expect(verifyRow()).toHaveCount(1);
  await expect(verifyRow()).toContainText(verification.recipient);
  await expect(verifyRow().getByRole("button", { name: "Not Verified", exact: true })).toBeVisible();
  await verifyRow().getByRole("button", { name: "Verified", exact: true }).click();
  await expect(verifyRow().getByRole("button", { name: "Verified", exact: true })).toHaveCount(0, { timeout: 30_000 });
  // Stored as status "completed" with result "verified"; the letter is generated and attached.
  await expect(verifyRow().getByRole("cell", { name: "completed", exact: true })).toBeVisible();
  await expect(verifyRow().getByText("verified", { exact: true })).toBeVisible();
  await expect(verifyRow().getByRole("button", { name: "View letter" })).toBeVisible();
  await expect(verifyRow().getByRole("button", { name: "Reopen" })).toBeVisible();

  // Reciprocity (out of AZ): fee unpaid → record the check → approve.
  const recRow = () => page.getByRole("row").filter({ hasText: reciprocity.destination });
  await expect(recRow()).toHaveCount(1);
  await expect(recRow()).toContainText(reciprocity.boardEmail);
  await expect(recRow().getByText("pending · fee unpaid", { exact: true })).toBeVisible();
  await recordOfflinePayment(recRow(), { amount: "150.00", reference: `${staffInvoice.reference}-REC` });
  await expect(recRow().getByText("pending · fee paid", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(recRow().getByRole("button", { name: "Record offline payment" })).toHaveCount(0);
  await recRow().getByRole("button", { name: "Approve" }).click();
  await expect(recRow().getByRole("button", { name: "Approve" })).toHaveCount(0, { timeout: 30_000 });
  // An approved transfer is stored as "completed".
  await expect(recRow().getByText("completed · fee paid", { exact: true })).toBeVisible();
  await expect(recRow().getByRole("button", { name: "Reopen" })).toBeVisible();
  expect(dialogs.filter((message) => message.startsWith("alert: Update failed"))).toEqual([]);

  // The member sees all three outcomes; the name on the account is unchanged.
  await as(browser, "holder", async (member) => {
    await member.goto("/account/requests");
    const renamed = member.locator("#name-change").getByRole("listitem").filter({ hasText: nameChange.newName });
    await expect(renamed.getByText("rejected", { exact: true })).toBeVisible();
    await expect(renamed).toContainText("Note from ABCAC: Denied by the end-to-end suite: test request.");
    const verified = member.locator("#verification").getByRole("listitem").filter({ hasText: verification.purpose });
    await expect(verified.getByText("completed", { exact: true })).toBeVisible();
    await expect(verified).toContainText("Outcome: Verified");
    await expect(verified.getByRole("button", { name: "View Letter" })).toBeVisible();
    const transfer = member.locator("#reciprocity").getByRole("listitem").filter({ hasText: reciprocity.destination });
    await expect(transfer).toContainText(`OUT of AZ: ${reciprocity.credential} → ${reciprocity.destination} · fee paid`);
    await expect(transfer.getByText("completed", { exact: true })).toBeVisible();
    await member.goto("/account");
    await expect(member.getByRole("heading", { name: `Welcome back, ${holder.firstName}` })).toBeVisible();
  });
});

test("staff record the exam fee and pre-register the candidate", async ({ page, browser }) => {
  const exam = seed.candidate.examCode;
  await page.goto("/admin/testing");
  await expect(page.getByRole("heading", { name: "Exam Pre-Registration", level: 1 })).toBeVisible();

  // The remote-proctored request journey 6 filed (the seeded in-person one is left awaiting payment).
  const queueRow = page.getByRole("row").filter({ hasText: candidate.email }).filter({ hasText: "Remote" }).filter({ hasText: "Awaiting payment" });
  test.skip((await queueRow.count()) === 0, "No remote exam request is awaiting payment: journey 6 did not file one in this run.");
  await expect(queueRow.first()).toContainText(exam);
  await expect(queueRow.first().getByRole("cell", { name: "Not paid", exact: true })).toBeVisible();
  await queueRow.first().getByRole("link", { name: /Review/ }).click();
  await expect(page).toHaveURL(/\/admin\/testing\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: `${exam} Pre-Registration`, level: 1 })).toBeVisible();
  await expect(page.getByText("Remote proctored", { exact: true }).or(page.getByText("Remote", { exact: true })).first()).toBeVisible();

  // Pre-registration cannot start before the fee is recorded.
  const reference = page.getByLabel("SMT candidate / registration reference");
  const preRegister = page.getByRole("button", { name: "Mark pre-registered & notify" });
  await hydrated(preRegister);
  await reference.fill(runData.examReference);
  await preRegister.click();
  await expect(page.getByText("Payment has not been recorded for this request yet. Record the check or money order first, or wait for the card payment to clear.")).toBeVisible();

  // The check arrives.
  await expect(page.getByText("This request is awaiting payment. If the candidate paid by check or money order, record it here to move the request into the pre-registration queue.")).toBeVisible();
  // The amount is pre-filled with the catalog fee for this exam and mode.
  const paid = await recordOfflinePayment(page.getByRole("main"), { reference: `${staffInvoice.reference}-EXAM` });
  expect(Number(paid)).toBeGreaterThan(0);
  await expect(page.getByRole("button", { name: "Record offline payment" })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(/· Paid — ready to pre-register · /)).toBeVisible();

  // Pre-register with the testing vendor's reference.
  await reference.fill(runData.examReference);
  await preRegister.click();
  await expect(page.getByText(/· Pre-registered with SMT · /)).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByLabel("SMT candidate / registration reference")).toHaveValue(runData.examReference);

  // The candidate sees the request pre-registered, paid, with the reference — and a message about it.
  await as(browser, "candidate", async (member) => {
    await member.goto("/account/testing");
    const list = member.getByRole("heading", { name: "Your testing requests" }).locator('xpath=ancestor::div[contains(@class,"rounded-3xl")][1]');
    const done = list.locator("div.rounded-2xl").filter({ hasText: `SMT reference: ${runData.examReference}` });
    await expect(done).toHaveCount(1);
    await expect(done.getByText(`${exam} · Remote proctored`, { exact: true })).toBeVisible();
    await expect(done).toContainText(/Submitted [A-Z][a-z]{2} \d{1,2}, \d{4} · Pre-registration complete/);
    await expect(done.getByText(new RegExp(`^Payment: Paid \\$${paid.replace(".", "\\.")} on [A-Z][a-z]{2} \\d{1,2}, \\d{4}$`))).toBeVisible();
    await expect(done.getByRole("link", { name: "Saved — see amount and how to pay" })).toHaveCount(0);
    // The seeded in-person request is untouched.
    await expect(list.locator("div.rounded-2xl").filter({ has: member.getByText(`${exam} · In person`, { exact: true }) }).filter({ hasText: "Awaiting payment" }).first()).toBeVisible();

    await member.goto("/account/messages");
    await expect(member.getByRole("button").filter({ hasText: "Your exam pre-registration is complete" }).first()).toBeVisible({ timeout: 30_000 });
  });
});

test("staff accept one uploaded document and reject another; each member sees the result", async ({ page, browser }) => {
  const dialogs = acceptDialogs(page, runData.documentRejection);
  await page.goto("/admin/documents");
  await expect(page.getByRole("heading", { name: "Document Review" })).toBeVisible();

  // The applicant's paper packet (journey 3): accepted.
  const accepted = () => page.getByRole("row").filter({ hasText: runData.applicationPacketFile });
  // The holder's recertification packet (journey 5): rejected, with a reason.
  const rejected = () => page.getByRole("row").filter({ hasText: runData.renewalPacketFile });
  test.skip((await accepted().count()) === 0 || (await rejected().count()) === 0, "This run's packets were not uploaded (journeys 3 and 5 reused packets from an earlier run).");

  await expect(accepted()).toContainText(applicant.fullName);
  await expect(accepted().getByText("pending", { exact: true })).toBeVisible();
  const approve = accepted().getByRole("button", { name: "Approve" });
  await hydrated(approve);
  await approve.click();
  await expect(accepted().getByRole("button", { name: "Reopen" })).toBeVisible({ timeout: 30_000 });
  await expect(accepted().getByText("approved", { exact: true })).toBeVisible();

  await expect(rejected()).toContainText(holder.fullName);
  await rejected().getByRole("button", { name: "Reject" }).click();
  await expect(rejected().getByRole("button", { name: "Reopen" })).toBeVisible({ timeout: 30_000 });
  await expect(rejected().getByText("rejected", { exact: true })).toBeVisible();
  expect(dialogs.some((message) => message.startsWith("prompt: Reason (optional, shared with the member)"))).toBe(true);
  // No row reported a failed update (the empty route announcer is also role=alert).
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);

  await as(browser, "applicant", async (member) => {
    await member.goto("/account/documents");
    const item = member.getByRole("listitem").filter({ hasText: runData.applicationPacketFile });
    await expect(item).toHaveCount(1);
    await expect(item.getByText("approved", { exact: true })).toBeVisible();
    // A reviewed document can no longer be removed by the member.
    await expect(item.getByRole("button", { name: "Delete" })).toHaveCount(0);
  });
  await as(browser, "holder", async (member) => {
    await member.goto("/account/documents");
    const item = member.getByRole("listitem").filter({ hasText: runData.renewalPacketFile });
    await expect(item).toHaveCount(1);
    await expect(item.getByText("rejected", { exact: true })).toBeVisible();
    await expect(item).toContainText(`Review notes: ${runData.documentRejection}`);
    await expect(item.getByRole("button", { name: "Delete" })).toHaveCount(0);
  });
});

test("staff deactivate an account and that member can no longer sign in", async ({ page, browser }) => {
  // The account journey 1 registered and an earlier test approved — never a seeded account.
  const dialogs = acceptDialogs(page, runData.deactivationReason);
  await page.goto(`/admin/members?q=${encodeURIComponent(signupAccount.email)}`);
  const row = page.getByRole("row").filter({ hasText: signupAccount.email });
  test.skip((await row.count()) === 0, "This run's signup account does not exist (the mail catcher is off, so journey 1 could not finish).");
  await expect(row.getByText("approved", { exact: true })).toBeVisible();

  // Before: the member can sign in.
  const signedOut = { cookies: [], origins: [] };
  const context = await browser.newContext({ baseURL: BASE_URL, storageState: signedOut });
  const memberPage = await context.newPage();
  try {
    await login(memberPage, { role: "pending", firstName: signupAccount.firstName, lastName: signupAccount.lastName, fullName: signupAccount.fullName, email: signupAccount.email, password: signupAccount.password });
    await expect(memberPage).toHaveURL(/\/account$/);

    const deactivate = row.getByRole("button", { name: "Deactivate" });
    await hydrated(deactivate);
    await deactivate.click();
    await expect(page.getByRole("row").filter({ hasText: signupAccount.email }).getByText("deactivated", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(dialogs.some((message) => message.startsWith(`prompt: Deactivate ${signupAccount.fullName}?`))).toBe(true);
    await expect(page.getByRole("row").filter({ hasText: signupAccount.email }).getByRole("button", { name: "Deactivate" })).toHaveCount(0);

    // The session the member already had is closed at once…
    await memberPage.goto("/account/ceus");
    await expect(memberPage).not.toHaveURL(/\/account\/ceus$/);
    await expect(memberPage.getByRole("heading", { name: "Continuing Education Unit Tracker" })).toHaveCount(0);
  } finally {
    await context.close();
  }

  // …and a fresh sign-in is refused.
  const fresh = await browser.newContext({ baseURL: BASE_URL, storageState: signedOut });
  const freshPage = await fresh.newPage();
  try {
    await freshPage.goto("/login");
    await submitLogin(freshPage, signupAccount.email, signupAccount.password);
    await expect(freshPage.getByText("This account has been deactivated. Contact ABCAC at abcac@abcac.org or 480-980-1770 to restore access.", { exact: true })).toBeVisible();
    await expect(freshPage.getByText(/banned/i)).toHaveCount(0);
    await expect(freshPage).toHaveURL(/\/login$/);
    await freshPage.goto("/account");
    await expect(freshPage).toHaveURL(/\/portal\?next=%2Faccount$/);
  } finally {
    await fresh.close();
  }
});

test("staff send a message to a member and read the member's message", async ({ page, browser }) => {
  await page.goto("/admin/messaging");
  await expect(page.getByRole("heading", { name: "Messaging", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Compose new message" })).toBeVisible();

  const send = page.getByRole("button", { name: "Send Message" });
  await hydrated(send);
  const form = send.locator("xpath=ancestor::form[1]");
  const memberSelect = form.getByLabel("Member");
  await memberSelect.selectOption(await optionValueByText(memberSelect, `(${holder.email})`));
  await form.getByLabel("Subject").fill(staffMessage.subject);
  await form.getByLabel("Message").fill(staffMessage.body);
  await send.click();
  await expect(form.getByRole("status")).toHaveText("Message sent.", { timeout: 30_000 });

  // The message the holder sent in journey 8 reached the staff inbox.
  await page.reload();
  await expect(page.getByRole("heading", { name: "All threads" })).toBeVisible();
  const thread = page.getByRole("button", { expanded: false }).filter({ hasText: holder.fullName }).filter({ hasText: holder.email });
  await expect(thread).toHaveCount(1);
  await hydrated(thread);
  await thread.click();
  const openThread = page.getByRole("button", { expanded: true }).filter({ hasText: holder.email }).locator("xpath=..");
  await expect(openThread.getByText(memberMessage.subject, { exact: true })).toBeVisible();
  await expect(openThread.getByText(memberMessage.body, { exact: true })).toBeVisible();
  await expect(openThread.getByText(staffMessage.subject, { exact: true })).toBeVisible();
  // Opening the thread marks the member's messages read: the "new" badge goes away.
  await expect(page.getByRole("button", { expanded: true }).filter({ hasText: holder.email })).not.toContainText(/\d+ new/);

  await as(browser, "holder", async (member) => {
    await member.goto("/account/messages");
    const received = member.getByRole("button").filter({ hasText: staffMessage.subject });
    await expect(received).toHaveCount(1, { timeout: 30_000 });
    await expect(received).not.toContainText("You → ABCAC");
    await received.click();
    await expect(member.getByText(staffMessage.body, { exact: true })).toBeVisible();
  });
});

test("staff find a member by search", async ({ page }) => {
  // Member Search (instant lookup).
  await page.goto("/admin/search");
  await expect(page.getByRole("heading", { name: "Member Search", level: 1 })).toBeVisible();
  const box = page.getByRole("textbox", { name: "Search by name or email" });
  const search = page.getByRole("button", { name: "Search", exact: true });
  await hydrated(search);
  await box.fill(holder.email);
  await search.click();
  const hit = page.getByRole("row").filter({ hasText: holder.email });
  await expect(hit).toHaveCount(1, { timeout: 30_000 });
  await expect(hit.getByRole("link", { name: holder.fullName })).toBeVisible();

  await box.fill(`no-such-member-${Date.now()}`);
  await search.click();
  await expect(page.getByText("No matches found.")).toBeVisible({ timeout: 30_000 });

  // Members list, filtered by name, through to the member's record.
  await page.goto("/admin/members");
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search members" }).fill(holder.lastName);
  await page.getByRole("searchbox", { name: "Search members" }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]q=${encodeURIComponent(holder.lastName)}`));
  const memberRow = page.getByRole("row").filter({ hasText: holder.email });
  await expect(memberRow).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: applicant.email })).toHaveCount(0);
  await memberRow.getByRole("link", { name: holder.fullName }).click();
  await expect(page).toHaveURL(/\/admin\/members\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: holder.fullName, level: 1 })).toBeVisible();
  await expect(page.getByText(seed.holder.certNumber).first()).toBeVisible();
});

test("staff download the CSV exports", async ({ page }) => {
  await page.goto("/admin/reports");
  await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();

  for (const [label, path] of [
    ["Members CSV", "/api/admin/export/members"],
    ["Payments CSV", "/api/admin/export/payments"],
    ["Expiring CSV", "/api/admin/export/expiring"],
  ] as const) {
    const link = page.getByRole("link", { name: label });
    await expect(link).toHaveAttribute("href", path);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename(), label).toMatch(/\.csv$/);
    expect(await download.failure()).toBeNull();

    const response = await page.request.get(path);
    expect(response.status(), label).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");
    expect(response.headers()["content-disposition"]).toMatch(/^attachment; filename=".+\.csv"$/);
    const lines = (await response.text()).trim().split(/\r?\n/);
    // A header row, comma separated.
    expect(lines[0].split(",").length, `${label} header`).toBeGreaterThan(2);
    if (label === "Members CSV") expect(lines.some((line) => line.includes(holder.email))).toBe(true);
  }
});

test("superadmin-only controls are hidden from plain staff", async ({ page, browser }) => {
  // Plain staff: the Members page does not offer role changes…
  await page.goto(`/admin/members?q=${encodeURIComponent(holder.lastName)}`);
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: holder.email })).toHaveCount(1);
  await expect(page.getByText(/grant or revoke staff access/)).toHaveCount(0);
  await expect(page.locator('select[aria-label^="Role for "]')).toHaveCount(0);
  // …nor does a member's record.
  await page.getByRole("row").filter({ hasText: holder.email }).getByRole("link", { name: holder.fullName }).click();
  await expect(page.getByRole("heading", { name: holder.fullName, level: 1 })).toBeVisible();
  await expect(page.getByText("Portal role", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update role" })).toHaveCount(0);
  await expect(page.locator('select[aria-label="Role"]')).toHaveCount(0);
  const memberUrl = page.url();

  // Superadmin: the same pages offer them.
  await as(browser, "superadmin", async (admin) => {
    await admin.goto("/admin");
    await expect(admin.getByRole("heading", { name: "Command center", level: 1 })).toBeVisible();
    await expect(admin.getByText("Superadmin", { exact: true }).first()).toBeVisible();
    await expect(admin.getByText(superadmin.fullName).first()).toBeVisible();

    await admin.goto(`/admin/members?q=${encodeURIComponent(holder.lastName)}`);
    await expect(admin.getByText(/grant or revoke staff access/)).toBeVisible();
    const roleSelect = admin.locator(`select[aria-label="Role for ${holder.fullName}"]`);
    await expect(roleSelect).toHaveCount(1);
    await expect(roleSelect).toHaveValue("member");
    await expect(roleSelect.locator("option")).toHaveText(["Member", "Admin", "Superadmin"]);

    await admin.goto(memberUrl);
    await expect(admin.getByRole("heading", { name: holder.fullName, level: 1 })).toBeVisible();
    await expect(admin.getByText("Portal role", { exact: true })).toBeVisible();
    // Present, and inert until a different role is chosen (nothing is changed here).
    await expect(admin.getByRole("button", { name: "Update role" })).toBeDisabled();
  });
});
