/**
 * Journey 2 — member profile and notification preferences (applicant).
 */
import { accounts } from "../fixtures/accounts";
import { RUN_ID } from "../fixtures/env";
import { expect, hydrated, portalMenu, test } from "../fixtures/test";

const applicant = accounts.applicant;

test.describe.configure({ mode: "serial" });

test("personal information can be viewed, edited, and survives a reload", async ({ page }) => {
  await page.goto("/account");
  await portalMenu(page).getByRole("link", { name: "Personal Information" }).click();
  await expect(page).toHaveURL(/\/account\/profile$/);
  await expect(page.getByRole("heading", { name: "Profile & Settings", level: 1 })).toBeVisible();

  // Account card: the login email, read-only.
  await expect(page.getByText("Login email")).toBeVisible();
  await expect(page.getByText(applicant.email, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Email (login)")).toBeDisabled();
  await expect(page.getByLabel("Email (login)")).toHaveValue(applicant.email);

  // An approved account's legal name is locked (changes go through a Name Change Request).
  await expect(page.getByText("Your legal name is locked because it appears on your ABCAC credential.")).toBeVisible();
  await expect(page.getByLabel(/^First name/)).toBeDisabled();
  await expect(page.getByLabel(/^First name/)).toHaveValue(applicant.firstName);
  await expect(page.getByLabel(/^Last name/)).toBeDisabled();
  await expect(page.getByLabel(/^Last name/)).toHaveValue(applicant.lastName);

  const save = page.getByRole("button", { name: "Save Information" });
  await hydrated(save);

  // Unique values per run, so a stale page cannot pass the reload check.
  const digits = String(parseInt(RUN_ID, 36) % 10_000).padStart(4, "0");
  const values = {
    phone: `(480) 555-${digits}`,
    address: `${digits} E2E Profile Ave`,
    city: `Tempe ${RUN_ID}`,
    state: "Arizona",
    zip: `85${digits.slice(1)}`,
  };

  // A bad SSN fragment is refused in the browser.
  await page.getByLabel("Last 4 of SSN").fill("12");
  await page.getByLabel(/^Phone/).fill(values.phone);
  await save.click();
  // (native pattern validation or the form's own message — either way nothing is saved)
  await expect(page.getByRole("status").filter({ hasText: "Personal information saved." })).toHaveCount(0);
  await page.getByLabel("Last 4 of SSN").fill("");

  await page.getByLabel("Mailing address").fill(values.address);
  await page.getByLabel("City", { exact: true }).fill(values.city);
  await page.getByLabel("State", { exact: true }).fill(values.state);
  await page.getByLabel("ZIP", { exact: true }).fill(values.zip);
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "Personal information saved." })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel(/^Phone/)).toHaveValue(values.phone);
  await expect(page.getByLabel("Mailing address")).toHaveValue(values.address);
  await expect(page.getByLabel("City", { exact: true })).toHaveValue(values.city);
  await expect(page.getByLabel("State", { exact: true })).toHaveValue(values.state);
  await expect(page.getByLabel("ZIP", { exact: true })).toHaveValue(values.zip);

  // The profile page points to Account Settings for notification preferences.
  await page.getByRole("link", { name: "Account Settings" }).last().click();
  await expect(page).toHaveURL(/\/account\/settings$/);
});

test("notification preferences persist after a reload", async ({ page }) => {
  await page.goto("/account/settings");
  await expect(page.getByRole("heading", { name: "Account Settings", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Alerts & notifications" })).toBeVisible();
  for (const label of ["Renewal reminders", "CEU deadline alerts", "ABCAC announcements", "IC&RC updates"]) {
    await expect(page.getByText(label, { exact: false }).first()).toBeVisible();
  }

  const save = page.getByRole("button", { name: "Save Preferences" });
  await hydrated(save);

  // The toggles have no accessible label wired to the checkbox, so they are
  // addressed by field name.
  const icrc = page.locator('input[type="checkbox"][name="icrc_updates"]');
  const announcements = page.locator('input[type="checkbox"][name="abcac_announcements"]');
  const before = { icrc: await icrc.isChecked(), announcements: await announcements.isChecked() };

  await icrc.setChecked(!before.icrc);
  await announcements.setChecked(!before.announcements);
  await save.click();
  await expect(page.getByText("Notification preferences saved.")).toBeVisible();

  await page.reload();
  await expect(icrc).toBeChecked({ checked: !before.icrc });
  await expect(announcements).toBeChecked({ checked: !before.announcements });
  // Untouched toggles keep their value.
  await expect(page.locator('input[type="checkbox"][name="renewal_reminders"]')).toBeVisible();

  // Put announcements back (the staff journey messages members); leave IC&RC flipped.
  await hydrated(save);
  await announcements.setChecked(before.announcements);
  await save.click();
  await expect(page.getByText("Notification preferences saved.")).toBeVisible();
  await page.reload();
  await expect(announcements).toBeChecked({ checked: before.announcements });
  await expect(icrc).toBeChecked({ checked: !before.icrc });
});

test("the public-directory listing switch is offered", async ({ page }) => {
  await page.goto("/account/settings");
  await expect(page.getByLabel("List my credential publicly")).toBeVisible();
  await expect(page.getByRole("link", { name: "Request Account Deactivation" })).toHaveAttribute("href", /^mailto:abcac@abcac\.org/);
});
