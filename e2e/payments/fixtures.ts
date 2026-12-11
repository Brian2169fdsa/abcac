/**
 * Shared helpers for the payments-ON suite (e2e/payments/**).
 *
 * The suite runs against a build with online payment switched on and the LOCAL
 * Stripe stand-in (scripts/local-stack/stripe-stub/server.mjs). It creates its
 * own accounts — pay-<label>-<run id>@test.local — through the service-role
 * admin API of the LOCAL Supabase stack and never touches the seeded accounts.
 * `zz-cleanup.teardown.ts` removes them when the run ends.
 *
 * Run it with scripts/local-stack/e2e-payments.sh. See docs/ship/15-payments-test.md.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test as base, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from "playwright/test";
import { BASE_URL, RUN_ID } from "../fixtures/env";
import { hydrated } from "../fixtures/test";

export { expect, BASE_URL, RUN_ID, hydrated };
export type { Page, Locator, BrowserContext, Browser, APIRequestContext };

const ROOT = path.resolve(__dirname, "..", "..");

// ── Environment ──────────────────────────────────────────────────────────────

/** True only when the app under test was built with online payment on (e2e-payments.sh sets it). */
export const PAYMENTS_ON = process.env.E2E_PAYMENTS_ENABLED === "true";
export const STUB_URL = (process.env.PAY_STUB_URL ?? "http://127.0.0.1:4242").replace(/\/+$/, "");
export const MAILPIT_URL = (process.env.E2E_MAILPIT_URL ?? "http://127.0.0.1:54324").replace(/\/+$/, "");
export const PASSWORD = "Test-Passw0rd!";

function readEnvFile(): Record<string, string> {
  const file = path.join(ROOT, ".env.test.local");
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function assertLocal(label: string, url: string) {
  let host = "";
  try { host = new URL(url).hostname; } catch { /* handled below */ }
  if (!["localhost", "127.0.0.1"].includes(host)) {
    throw new Error(`REFUSING TO RUN: ${label} (${url}) is not a local address. The payments suite only runs against the local stack.`);
  }
}

let cachedAdmin: SupabaseClient | null = null;
/** Service-role client for the LOCAL Supabase stack. Throws for any non-local address. */
export function db(): SupabaseClient {
  if (cachedAdmin) return cachedAdmin;
  const file = readEnvFile();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || file.NEXT_PUBLIC_SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || file.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set (.env.test.local is written by scripts/local-stack/up.sh).");
  assertLocal("the Supabase address", url);
  assertLocal("the app under test", BASE_URL);
  assertLocal("the Stripe stand-in", STUB_URL);
  cachedAdmin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
  return cachedAdmin;
}

export function must<T>(label: string, result: { data: T; error: { message?: string } | null }): T {
  if (result.error) throw new Error(`${label}: ${result.error.message ?? JSON.stringify(result.error)}`);
  return result.data;
}

export const test = base;
export const SKIP_REASON = "Payments suite: run scripts/local-stack/e2e-payments.sh (needs a payments-ON build and the Stripe stand-in).";
/** Call at the top of every spec file: the whole file skips unless payments are on. */
export function paymentsSuite(): void {
  test.skip(() => !PAYMENTS_ON, SKIP_REASON);
}

// ── Catalog (the source of truth the assertions compare against) ─────────────

export interface CatalogProduct {
  slug: string;
  name: string;
  price: number;
  category: string;
  exam_mode: string | null;
  billing?: string;
}
export const CATALOG: CatalogProduct[] = JSON.parse(readFileSync(path.join(ROOT, "src/data/products.json"), "utf8")).products;
export const TEST_PRICE_MAP: Record<string, string> = JSON.parse(readFileSync(path.join(ROOT, "src/data/stripe-price-map.test.json"), "utf8"));

/**
 * Catalog products with no price id in src/data/stripe-price-map.test.json. A member who reaches
 * checkout for one of these is told "This item isn't available for checkout yet". The owner closes
 * the gap with `npm run seed:stripe` (docs/ship/15-payments-test.md). 01-menu-catalog-handoff.spec.ts
 * fails when the gap changes in either direction, so this list cannot go stale silently.
 */
export const KNOWN_UNPRICED = ["peer-recovery-associate-application-fee"];

export function product(slug: string): CatalogProduct {
  const found = CATALOG.find((p) => p.slug === slug);
  if (!found) throw new Error(`no catalog product ${slug}`);
  return found;
}
export const cents = (slug: string) => Math.round(product(slug).price * 100);
/** "$1,234.50" — how the stand-in's page and the Finance page print money. */
export const usd = (amountCents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amountCents / 100);
/** "$1234.50" — how the member's Invoices & Receipts page prints money. */
export const plainUsd = (amountCents: number) => "$" + (amountCents / 100).toFixed(2);

// ── Accounts ─────────────────────────────────────────────────────────────────

export interface TestAccount {
  id: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  fullName: string;
}

const day = 86_400_000;
export const isoDate = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10);
const isoTime = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();

/** The email of an account this run owns. `label` must be unique within the run. */
export const accountEmail = (label: string) => `pay-${label}-${RUN_ID}@test.local`.toLowerCase();
/** Every account any payments run created: pay-<label>-<run>@test.local. */
export const OWN_ACCOUNT = /^pay-[a-z0-9-]+@test\.local$/;

/**
 * Create an approved, confirmed account. `label` is "<role>-<purpose>"; the last
 * name carries the run id so Finance can be searched for exactly this payer.
 */
export async function createAccount(label: string, options: { staff?: boolean; firstName?: string } = {}): Promise<TestAccount> {
  const admin = db();
  const email = accountEmail(label);
  const firstName = options.firstName ?? (options.staff ? "Paystaff" : "Paymember");
  const lastName = `${label.replace(/[^a-z0-9]/gi, "")}${RUN_ID}`.slice(0, 60);
  const created = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { first_name: firstName, last_name: lastName, phone: "(480) 555-0142", cert_status: "applying" },
  });
  let id = created.data.user?.id ?? "";
  if (created.error || !id) {
    // A worker that restarted after a failed test runs the file's beforeAll again: reuse the account.
    id = (await findAccounts(new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)))[0]?.id ?? "";
    if (!id) throw new Error(`create ${email}: ${created.error?.message}`);
  }
  must(`profile ${email}`, await admin.from("profiles").update({
    address_line1: "200 Payment Test Way", city: "Phoenix", state: "Arizona", zip_code: "85001", date_of_birth: "1985-06-15",
    account_status: "approved", account_submitted_at: isoTime(-30), account_reviewed_at: isoTime(-29),
    ...(options.staff ? { portal_role: "admin" } : {}),
  }).eq("id", id).select("id").single());
  return { id, email, password: PASSWORD, firstName, lastName, fullName: `${firstName} ${lastName}` };
}

/** Delete accounts (and what staff accounts leave behind), as scripts/seed-test-data.mjs does. */
export async function deleteAccounts(ids: string[]): Promise<void> {
  const admin = db();
  for (const id of ids) {
    await admin.from("ceu_records").delete().eq("member_id", id);
    await admin.from("documents").delete().eq("member_id", id);
    await admin.from("admin_audit_log").delete().eq("admin_id", id);
    await admin.from("member_tasks").delete().eq("created_by", id);
    await admin.from("member_tasks").delete().eq("member_id", id);
    await admin.from("reminder_log").update({ sent_by: null }).eq("sent_by", id);
    await admin.from("reciprocity_requests").update({ reviewed_by: null }).eq("reviewed_by", id);
    await admin.from("contact_messages").update({ handled_by: null }).eq("handled_by", id);
    // payments / payment_submissions keep their rows with member_id NULL when a profile goes
    // (ON DELETE SET NULL). On the local test stack they are disposable: remove this account's.
    await admin.from("payments").delete().eq("member_id", id);
    await admin.from("payment_submissions").delete().eq("member_id", id);
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error && !/not found/i.test(error.message)) throw new Error(`delete ${id}: ${error.message}`);
  }
}

/** Ids of every account whose email matches `pattern`. */
export async function findAccounts(pattern: RegExp): Promise<{ id: string; email: string }[]> {
  const admin = db();
  const found: { id: string; email: string }[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`list users: ${error.message}`);
    for (const user of data.users) if (pattern.test(user.email ?? "")) found.push({ id: user.id, email: user.email ?? "" });
    if (data.users.length < 200) break;
  }
  return found;
}

// ── Signing in ───────────────────────────────────────────────────────────────

const states = new Map<string, Awaited<ReturnType<BrowserContext["storageState"]>>>();

/** A fresh browser context signed in as `account` (the real /login form, once per account per worker). */
export async function signedIn(browser: Browser, account: TestAccount): Promise<{ context: BrowserContext; page: Page }> {
  let state = states.get(account.id);
  if (!state) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    const submit = page.getByRole("button", { name: "Sign In" });
    await hydrated(submit);
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await submit.click();
    await page.waitForURL((url) => url.pathname !== "/login", { timeout: 60_000 });
    state = await context.storageState();
    states.set(account.id, state);
    await context.close();
  }
  const context = await browser.newContext({ storageState: state });
  const page = await context.newPage();
  return { context, page };
}

// ── The Stripe stand-in ──────────────────────────────────────────────────────

export interface StubLineItem { description: string; quantity: number; amount_total: number; price: { id: string; unit_amount: number; recurring: unknown; metadata: Record<string, string> } }
export interface StubSession {
  id: string; status: string; payment_status: string; mode: string; amount_total: number; currency: string;
  metadata: Record<string, string>; client_reference_id: string | null; customer: string | null; customer_email: string | null;
  payment_intent: string | null; subscription: string | null; invoice: string | null; success_url: string; cancel_url: string | null;
  url_for_test: string; line_items: StubLineItem[]; charge: string | null;
}
export interface StubDelivery { event_id: string; type: string; status: number; body: string; note: string; bad_signature: boolean }
export interface StubEvent { id: string; type: string; data: { object: Record<string, unknown> } }

async function stubFetch<T>(pathname: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`${STUB_URL}${pathname}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`stand-in ${pathname} → ${response.status}: ${text}`);
  return JSON.parse(text) as T;
}

export const stub = {
  /** Every Checkout Session the app created for this member, oldest first. */
  sessionsOf: (memberId: string) => stubFetch<StubSession[]>(`/__control/sessions?client_reference_id=${memberId}`),
  session: (id: string) => stubFetch<StubSession>(`/__control/sessions/${id}`),
  /** Deliveries of one event, in order, with the app's HTTP status and answer. */
  deliveries: (eventId: string) => stubFetch<StubDelivery[]>(`/__control/deliveries?event_id=${eventId}`),
  events: (sessionId: string) => stubFetch<StubEvent[]>(`/__control/events?session_id=${sessionId}`),
  requests: () => stubFetch<Array<{ method: string; path: string; status: number; params: Record<string, unknown>; error: { message?: string; param?: string } | null; session_id?: string }>>(`/__control/requests`),
  /** Complete a session without the hosted page. `deliver: false` holds the webhook back. */
  complete: (sessionId: string, options: { paid?: boolean; deliver?: boolean } = {}) =>
    stubFetch<{ session: StubSession; event?: StubEvent; sent?: Array<{ event: StubEvent; delivery: StubDelivery }>; success_url: string }>(`/__control/complete`, { method: "POST", body: { session_id: sessionId, ...options } }),
  emit: (body: Record<string, unknown>) => stubFetch<{ event: StubEvent; delivery: StubDelivery }>(`/__control/emit`, { method: "POST", body }),
  redeliver: (eventId: string, options: { bad_signature?: boolean } = {}) =>
    stubFetch<{ delivery: StubDelivery }>(`/__control/redeliver`, { method: "POST", body: { event_id: eventId, ...options } }),
  prices: () => stubFetch<Array<{ id: string; slug: string; unit_amount: number; recurring: unknown }>>(`/__control/prices`),
};

/** The id in a stand-in checkout URL (http://127.0.0.1:4242/pay/cs_test_…). */
export function sessionIdFromUrl(url: string): string {
  const match = url.match(/\/pay\/(cs_test_[a-f0-9]+)/);
  if (!match) throw new Error(`not a stand-in checkout URL: ${url}`);
  return match[1];
}

/** Wait until the browser is on the stand-in's hosted checkout page; returns the session. */
export async function onCheckout(page: Page): Promise<StubSession> {
  await page.waitForURL((url) => url.origin === new URL(STUB_URL).origin && url.pathname.startsWith("/pay/"), { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();
  return stub.session(sessionIdFromUrl(page.url()));
}

/** What the stand-in's page shows for the session: one entry per line item. */
export async function checkoutLines(page: Page): Promise<Array<{ priceId: string; quantity: number; total: string }>> {
  const rows = page.getByTestId("line-item");
  const count = await rows.count();
  const lines = [];
  for (let i = 0; i < count; i++) {
    lines.push({
      priceId: (await rows.nth(i).getByTestId("line-price-id").innerText()).trim(),
      quantity: Number(await rows.nth(i).getByTestId("line-quantity").innerText()),
      total: (await rows.nth(i).getByTestId("line-total").innerText()).trim(),
    });
  }
  return lines;
}

/** Assert the hosted page charges exactly these catalog products (slug × quantity), nothing else. */
export async function expectCheckoutFor(page: Page, expected: Array<{ slug: string; quantity?: number }>): Promise<StubSession> {
  const session = await onCheckout(page);
  const lines = await checkoutLines(page);
  expect(lines.map((line) => ({ priceId: line.priceId, quantity: line.quantity, total: line.total }))).toEqual(
    expected.map((item) => ({
      priceId: TEST_PRICE_MAP[item.slug],
      quantity: item.quantity ?? 1,
      total: usd(cents(item.slug) * (item.quantity ?? 1)),
    })),
  );
  const total = expected.reduce((sum, item) => sum + cents(item.slug) * (item.quantity ?? 1), 0);
  await expect(page.getByTestId("amount-total")).toHaveText(usd(total));
  expect(session.amount_total).toBe(total);
  expect(session.currency).toBe("usd");
  return session;
}

/** Click a button on the stand-in's hosted page. */
export async function checkoutClick(page: Page, name: "Pay" | "Cancel" | "Card declined" | "Pay later (async)"): Promise<void> {
  await page.getByRole("button", { name, exact: true }).click();
}

/** "Pay" on the hosted page, then the app's "Payment confirmed" page. */
export async function payAndConfirm(page: Page): Promise<void> {
  await checkoutClick(page, "Pay");
  await page.waitForURL((url) => url.origin === new URL(BASE_URL).origin, { timeout: 60_000 });
}

/** Every event of a session was delivered once and the app answered 200. */
export async function expectDeliveredOk(sessionId: string, type: string): Promise<StubEvent> {
  const events = (await stub.events(sessionId)).filter((event) => event.type === type);
  expect(events, `one ${type} event for ${sessionId}`).toHaveLength(1);
  const deliveries = await stub.deliveries(events[0].id);
  expect(deliveries.map((d) => d.status)).toEqual([200]);
  return events[0];
}

// ── Database reads (service role; the assertions about what the webhook wrote) ─

export async function paymentsOf(memberId: string) {
  return must("payments", await db().from("payments").select("*").eq("member_id", memberId).order("created_at", { ascending: true })) as Array<Record<string, any>>;
}
export async function submissionsOf(memberId: string) {
  return must("payment_submissions", await db().from("payment_submissions").select("*").eq("member_id", memberId).order("created_at", { ascending: true })) as Array<Record<string, any>>;
}
export async function notificationsOf(memberId: string) {
  return must("notifications", await db().from("notifications").select("*").eq("member_id", memberId).order("created_at", { ascending: true })) as Array<Record<string, any>>;
}
/** What the payment code told the member (category "billing"); the welcome and form notices are not counted. */
export async function billingNoticesOf(memberId: string) {
  return (await notificationsOf(memberId)).filter((notice) => notice.category === "billing");
}
/** Every notice except the "account approved" welcome each new account gets. */
export async function noticesAfterWelcome(memberId: string) {
  return (await notificationsOf(memberId)).filter((notice) => notice.title !== "Your ABCAC account is approved");
}
export async function tasksOf(memberId: string) {
  return must("member_tasks", await db().from("member_tasks").select("*").eq("member_id", memberId).order("created_at", { ascending: true })) as Array<Record<string, any>>;
}
export async function row(table: string, id: string) {
  return must(table, await db().from(table).select("*").eq("id", id).single()) as Record<string, any>;
}

// ── Records the member pays for (inserted the way the portal's own forms store them) ─

export async function insertApplication(member: TestAccount, appType: "initial" | "renewal" | "ceu_workshop", certType: string | null, status = "submitted") {
  return must("application", await db().from("applications").insert({
    member_id: member.id, app_type: appType, cert_type: certType, status, submitted_at: new Date().toISOString(),
    attested: true, attested_at: new Date().toISOString(), signature_name: member.fullName,
  }).select("*").single()) as Record<string, any>;
}

export async function insertInvoice(member: TestAccount, description: string, amountCents: number) {
  return must("invoice", await db().from("invoices").insert({
    member_id: member.id, invoice_number: `INV-PAY-${RUN_ID}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase(), description, amount_cents: amountCents, status: "unpaid",
  }).select("*").single()) as Record<string, any>;
}

export async function insertTestingRequest(member: TestAccount, options: { mode: "in_person" | "remote"; credential?: string | null; examCode?: string }) {
  return must("testing request", await db().from("testing_requests").insert({
    member_id: member.id,
    purchaser_first_name: member.firstName, purchaser_last_name: member.lastName, purchaser_email: member.email,
    purchaser_phone: "(480) 555-0142", purchaser_address: "200 Payment Test Way, Phoenix, Arizona 85001", purchaser_date_of_birth: "1985-06-15",
    exam_code: options.examCode ?? "ADC", testing_mode: options.mode, testing_location: options.mode === "in_person" ? "Phoenix" : "Remote proctored",
    seeks_abcac_credential: Boolean(options.credential), credential_level: options.credential ?? null, azbbhe_approved: false, paying_for_other: false,
    tester_first_name: member.firstName, tester_last_name: member.lastName, tester_email: member.email,
    tester_address: "200 Payment Test Way, Phoenix, Arizona 85001", tester_date_of_birth: "1985-06-15",
    accommodations_requested: false, status: "awaiting_payment", payment_status: "unpaid",
  }).select("*").single()) as Record<string, any>;
}

export async function insertReciprocity(member: TestAccount, destination: string) {
  return must("reciprocity request", await db().from("reciprocity_requests").insert({
    member_id: member.id, direction: "out_of_az", credential: "CADAC", destination, status: "pending", payment_status: "unpaid",
  }).select("*").single()) as Record<string, any>;
}

export async function insertCertification(member: TestAccount, certType: string, certNumber: string, expiresInDays: number) {
  return must("certification", await db().from("certifications").insert({
    member_id: member.id, cert_type: certType, cert_number: certNumber, issued_date: isoDate(expiresInDays - 730), expiration_date: isoDate(expiresInDays), status: "active",
  }).select("*").single()) as Record<string, any>;
}

// ── The app's own checkout API, called with the member's signed-in cookies ───

export async function postCheckout(page: Page, body: Record<string, unknown>, route = "/api/stripe/checkout") {
  const response = await page.request.post(route, { data: body, headers: { "Content-Type": "application/json" } });
  const json = await response.json().catch(() => ({}));
  return { status: response.status(), body: json as { url?: string; error?: string; message?: string; workflow?: string } };
}

/** Payer details a general product checkout needs when the profile cannot supply them. */
export function payerForm(member: TestAccount) {
  return { firstName: member.firstName, lastName: member.lastName, email: member.email, phone: "(480) 555-0142" };
}

/** Emails the local mail catcher holds for an address (Supabase Auth mail only; the portal's own mail needs Resend). */
export async function mailTo(request: APIRequestContext, to: string): Promise<number> {
  const response = await request.get(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`, { timeout: 10_000 });
  expect(response.ok(), "the local mail catcher answers").toBe(true);
  return ((await response.json()) as { messages?: unknown[] }).messages?.length ?? 0;
}

// ── Driving the portal's own pay surfaces ────────────────────────────────────

const NEEDS_CREDENTIAL = new Set(["Certification", "Testing"]);

/**
 * The portal Payments page for one product (what the "pay" links on Application
 * Status and the public store hand-off open), then "Proceed to Payment".
 */
export async function proceedOnPaymentsPage(page: Page, slug: string, options: { applicationId?: string; goto?: boolean } = {}): Promise<void> {
  if (options.goto !== false) {
    await page.goto(`/account/payments?product=${encodeURIComponent(slug)}${options.applicationId ? `&application=${options.applicationId}` : ""}`);
  }
  const proceed = page.getByRole("button", { name: "Proceed to Payment" });
  await hydrated(proceed);
  await expect(proceed).toHaveCount(1);
  if (NEEDS_CREDENTIAL.has(product(slug).category)) await page.locator("#credentialLevel").selectOption("CADAC");
  await proceed.click();
}

/** Application Status card for one application ("Initial — CAC"). */
export function applicationCard(page: Page, heading: string | RegExp): Locator {
  return page.getByRole("heading", { name: heading, level: 3 }).locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
}

/** The row of the member's Invoices & Receipts "Payments" table for a product. */
export function receiptRow(page: Page, productName: string | RegExp): Locator {
  return page.getByRole("heading", { name: "Payments", level: 2 }).locator("xpath=following::table[1]").getByRole("row").filter({ hasText: productName });
}
/** The row of the member's Invoices & Receipts "Invoices" table for an invoice number. */
export function invoiceRow(page: Page, invoiceNumber: string): Locator {
  return page.getByRole("row").filter({ hasText: invoiceNumber });
}

/** Staff Finance, searched for one payer (the last name carries the run id): the matching rows. */
export async function financeRows(staffPage: Page, member: TestAccount): Promise<Locator> {
  await staffPage.goto(`/admin/finance?q=${encodeURIComponent(member.lastName)}`);
  await expect(staffPage.getByRole("heading", { name: "Payments", level: 2 }).or(staffPage.getByText("Search payer, product or check number")).first()).toBeVisible();
  return staffPage.getByRole("row").filter({ hasText: member.email });
}

/** The value of a Finance stat tile ("Refunded" → "$1,234.00"). */
export async function financeTile(staffPage: Page, label: string): Promise<string> {
  const tile = staffPage.getByText(label, { exact: true }).locator("xpath=..");
  return (await tile.locator("div").first().innerText()).trim();
}

/** Start checkout through the app's API and open the hosted page in `page`. */
export async function openCheckout(page: Page, body: Record<string, unknown>, route = "/api/stripe/checkout"): Promise<StubSession> {
  const answer = await postCheckout(page, body, route);
  expect(answer.status, `checkout started: ${JSON.stringify(answer.body)}`).toBe(200);
  await page.goto(answer.body.url!);
  return onCheckout(page);
}

/** Pay a session through the hosted page and wait for the app's confirmation page. */
export async function payOnPage(page: Page): Promise<void> {
  await payAndConfirm(page);
  await expect(page.getByRole("heading", { name: "Payment confirmed", level: 1 })).toBeVisible();
}
