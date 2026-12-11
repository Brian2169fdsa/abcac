/**
 * Setup project: sign each seeded role in once through the real login page and
 * save the browser state, so the journeys start signed in. The auth journey
 * (01) still exercises login itself.
 *
 * If this fails, the stack is not seeded per e2e/fixtures/SEED-CONTRACT.md (or
 * E2E_BASE_URL does not point at it).
 */
import fs from "node:fs";
import path from "node:path";
import { accounts, type Role } from "../fixtures/accounts";
import { authStatePath, BASE_URL } from "../fixtures/env";
import { expect, login, test as setup } from "../fixtures/test";

const SAVED_ROLES: Role[] = ["applicant", "holder", "candidate", "expired", "staff", "superadmin"];

for (const role of SAVED_ROLES) {
  setup(`sign in as ${role}`, async ({ page }) => {
    const account = accounts[role];
    await login(page, account);
    // Approved accounts land on the portal home, not the approval gate.
    await expect(page, `${account.email} must be an approved account`).toHaveURL(/\/account$/);
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
    const file = authStatePath(role);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await page.context().storageState({ path: file });
  });
}

/**
 * `next dev` compiles a route the first time it is requested, which can take
 * longer than an assertion's timeout when four workers hit cold routes at once.
 * Visit every route the journeys use once, here, so the journeys measure the
 * app and not the compiler. On a production build this takes a few seconds.
 * Set E2E_WARM=off to skip.
 */
const NIL = "00000000-0000-4000-8000-000000000000";
const WARM: Array<{ role: Role | null; paths: string[] }> = [
  { role: null, paths: ["/", "/portal", "/login", "/signup", "/forgot", "/testing", "/certification-renewal", "/initial-certification", "/store", "/store/testing-for-licensure-with-azbbhe", "/verify", "/directory", "/auth/confirm?token_hash=warm&type=signup"] },
  {
    role: "holder",
    paths: [
      "/account", "/account/profile", "/account/settings", "/account/experience", "/account/certification", "/account/forms?workflow=renewal%3Acounselor",
      "/account/applications", "/account/documents", "/account/ceus", "/account/renewals", "/account/invoices", "/account/payments", "/account/testing",
      `/account/testing/checkout?id=${NIL}`, "/account/requests", "/account/messages", "/account/certifications", "/account/notifications", "/account/onboarding",
      `/api/account/certificate/${NIL}`, "/api/notifications",
    ],
  },
  {
    role: "staff",
    paths: [
      "/admin", "/admin/approvals", "/admin/applications", `/admin/applications/${NIL}`, "/admin/ceus", "/admin/invoices", "/admin/finance", "/admin/renewals",
      "/admin/requests", "/admin/messaging", "/admin/search", "/admin/members", `/admin/members/${NIL}`, "/admin/reports", "/admin/testing", "/admin/documents",
      "/api/admin/export/members", "/api/admin/export/payments", "/api/admin/export/expiring",
    ],
  },
];

setup("warm the routes the journeys use", async ({ browser }) => {
  setup.skip(process.env.E2E_WARM === "off", "E2E_WARM=off");
  setup.setTimeout(900_000);
  for (const { role, paths } of WARM) {
    const context = await browser.newContext({ baseURL: BASE_URL, ...(role ? { storageState: authStatePath(role) } : {}) });
    try {
      for (const path of paths) {
        // Only the compile matters; 404s for the placeholder ids are expected.
        await context.request.get(path, { timeout: 180_000, failOnStatusCode: false, maxRedirects: 0 }).catch(() => undefined);
      }
    } finally {
      await context.close();
    }
  }
});
