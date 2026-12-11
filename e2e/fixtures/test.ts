/**
 * Shared helpers for the journey specs.
 *
 * Playwright is installed globally in this environment and only the
 * `playwright` package resolves from the repo, so specs import the test runner
 * from "playwright/test" (the same module "@playwright/test" re-exports).
 */
import { expect, test, type Locator, type Page } from "playwright/test";
import type { Account } from "./accounts";
import type { UploadFile } from "./files";

export { expect, test };
export type { Locator, Page };

/**
 * Wait until React has hydrated the element. The portal's forms are client
 * components with `onSubmit` handlers and no `method`; clicking submit before
 * hydration makes the browser do a native GET of the form (which, on /login,
 * would put the password in the URL). React 18 tags hydrated DOM nodes with
 * `__reactProps$…` keys, which is what this polls for.
 */
export async function hydrated(locator: Locator): Promise<void> {
  await locator.first().waitFor({ state: "visible" });
  await expect
    .poll(
      () => locator.first().evaluate((el) => Object.keys(el).some((key) => key.startsWith("__reactProps$") || key.startsWith("__reactFiber$"))),
      { message: "element was never hydrated by React", timeout: 30_000 },
    )
    .toBe(true);
}

/**
 * The floating assistant launcher (fixed, bottom-right, z-50) sits on top of
 * the right end of sticky action bars such as "Submit complete packet". Hide it
 * before clicking anything pinned to the bottom of the viewport.
 */
export async function hideAssistant(page: Page): Promise<void> {
  await page.evaluate(() => {
    const launcher = document.querySelector<HTMLElement>('button[aria-label="Open AI assistant"]');
    launcher?.parentElement?.style.setProperty("display", "none");
  });
}

/** Fill the /login form and submit. Does not wait for where it lands. */
export async function submitLogin(page: Page, email: string, password: string): Promise<void> {
  const submit = page.getByRole("button", { name: "Sign In" });
  await hydrated(submit);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await submit.click();
}

/** Sign in through the real login page and wait until the browser has left it. */
export async function login(page: Page, account: Account, options: { next?: string } = {}): Promise<void> {
  await page.goto(options.next ? `/login?next=${encodeURIComponent(options.next)}` : "/login");
  await submitLogin(page, account.email, account.password);
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 60_000 });
}

/** Click the top-bar "Sign Out" (a POST form to /logout) and wait for the public home page. */
export async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign Out" }).first().click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 60_000 });
}

/** Accept every alert/confirm/prompt on the page (prompts answered with `promptText`). Returns the messages seen. */
export function acceptDialogs(page: Page, promptText = ""): string[] {
  const seen: string[] = [];
  page.on("dialog", (dialog) => {
    seen.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.accept(dialog.type() === "prompt" ? promptText : undefined).catch(() => undefined);
  });
  return seen;
}

/**
 * The card (`div.rounded-xl` / `rounded-2xl`) that contains a heading. The app
 * has no test ids, so cards are found from their heading upwards.
 */
export function cardOf(heading: Locator): Locator {
  return heading.locator('xpath=ancestor::div[contains(@class,"rounded-xl") or contains(@class,"rounded-2xl")][1]');
}

/** The left-hand member portal menu (desktop). */
export function portalMenu(page: Page): Locator {
  return page.getByRole("navigation", { name: "Member portal" }).first();
}

/** The left-hand Admin Console menu (desktop). */
export function adminMenu(page: Page): Locator {
  return page.getByRole("navigation", { name: "Admin" }).first();
}

/** The "Online payment opens shortly" notice every pay surface shows while payments are off. */
export function paymentsPausedNotice(scope: Page | Locator): Locator {
  return scope.getByRole("status").filter({ hasText: "Online payment opens shortly" });
}

export const PAYMENTS_PAUSED_BODY_SNIPPET = 'pay by check or money order payable to "ABCAC"';

export interface PacketResult {
  /** True when this run filed the packet; false when an earlier run's packet was still in flight and was reused. */
  created: boolean;
  /** File name of the paper packet uploaded by this run (null when reused). */
  fileName: string | null;
}

/**
 * On /account/forms?workflow=…: complete the packet by "Paper upload" and
 * submit it. If an earlier run's packet for the same workflow is still awaiting
 * a staff decision the portal (correctly) refuses a duplicate, so that packet
 * is reused and `created` is false.
 */
export async function submitPaperPacket(page: Page, file: UploadFile): Promise<PacketResult> {
  await expect(page.getByRole("heading", { name: "Choose how you want to complete your packet" })).toBeVisible();
  const paperTab = page.getByRole("button", { name: "Paper upload", exact: true });
  await hydrated(paperTab);
  await hideAssistant(page);

  const submit = page.getByRole("button", { name: "Submit complete packet" });
  if (!(await submit.isVisible())) {
    // Locked: a submitted / under-review packet from an earlier run.
    await expect(page.getByText(/This packet has been submitted and is locked|ABCAC is reviewing this packet/)).toBeVisible();
    return { created: false, fileName: null };
  }

  await paperTab.click();
  await expect(page.getByRole("heading", { name: "Complete the original packet on paper" })).toBeVisible();
  await page.getByLabel("Completed paper packet (PDF, PNG or JPEG)").setInputFiles(file);
  await page.getByRole("button", { name: "Upload completed packet" }).click();
  await expect(page.getByText(`Uploaded: ${file.name}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Your packet is ready to submit.")).toBeVisible();

  await submit.click();
  await expect(page.getByText("Application submitted to ABCAC for review.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/This packet has been submitted and is locked for ABCAC review/)).toBeVisible();
  return { created: true, fileName: file.name };
}

/** The value of an `<option>` whose text contains `text` (member pickers list "Name (email)"). */
export async function optionValueByText(select: Locator, text: string): Promise<string> {
  const value = await select.locator("option", { hasText: text }).first().getAttribute("value");
  if (!value) throw new Error(`No option containing "${text}"`);
  return value;
}
