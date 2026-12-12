/**
 * End-to-end browser suite (Playwright). See e2e/README.md.
 *
 *   E2E_BASE_URL=http://localhost:3000 npm run e2e
 *
 * The suite never starts the app (no `webServer`): bring up the local Supabase
 * stack + the app first, seeded per e2e/fixtures/SEED-CONTRACT.md.
 *
 * Only the `playwright` package resolves in this environment, so the runner is
 * imported from "playwright/test" (identical to "@playwright/test").
 */
import path from "node:path";
import { defineConfig, devices } from "playwright/test";

// One id per run, shared with every worker through the environment.
process.env.E2E_RUN_ID ||= Date.now().toString(36);

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const OUTPUT = path.join(__dirname, "e2e", "fixtures", ".output");
const auth = (role: string) => path.join(OUTPUT, "auth", `${role}.json`);

const chrome = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };
const journey = (file: string) => new RegExp(`journeys/${file.replace(/[.]/g, "\\.")}$`);

/** Journeys that create the data the staff journey reviews. */
const MEMBER_DATA_PROJECTS = ["auth", "application", "ceus", "renewal", "exam", "requests", "records"];

export default defineConfig({
  testDir: "./e2e",
  outputDir: path.join(OUTPUT, "results"),
  // Files run in parallel; tests inside a file run in order.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 4,
  // Generous: the first hit of a route on `next dev` compiles it.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: path.join(OUTPUT, "report"), open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: process.env.E2E_TRACE === "on" ? "on" : "off",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    locale: "en-US",
    timezoneId: "America/Phoenix",
    acceptDownloads: true,
  },
  projects: [
    // Sign-in / sign-out per role. Runs before anything else: "Sign Out" ends EVERY session of
    // that account (Supabase's default global sign-out), so it must not run while another
    // journey is using a saved session of the same account.
    { name: "signin", testMatch: journey("00-sign-in-out.spec.ts"), use: chrome },
    // Signs every seeded role in once and saves the browser state; then warms the routes.
    { name: "setup", testMatch: /journeys\/00-auth\.setup\.ts$/, dependencies: ["signin"], use: chrome },

    // 1. Sign-up, sign-in/out, redirects, pending-approval, /auth/confirm.
    { name: "auth", testMatch: journey("01-auth.spec.ts"), dependencies: ["setup"], use: chrome },
    // 2. Member profile + notification preferences (applicant).
    { name: "profile", testMatch: journey("02-profile.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("applicant") } },
    // 3. Initial certification application with a document upload (applicant).
    { name: "application", testMatch: journey("03-application.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("applicant") } },
    // 4. CEU logging (holder).
    { name: "ceus", testMatch: journey("04-ceus.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("holder") } },
    // 5. Renewal + pay hand-off in payments-off mode (holder).
    { name: "renewal", testMatch: journey("05-renewal.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("holder") } },
    // 6. Exam registration (candidate).
    { name: "exam", testMatch: journey("06-exam.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("candidate") } },
    // 7. Name change, verification, reciprocity (holder).
    { name: "requests", testMatch: journey("07-requests.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("holder") } },
    // 8. Messages, invoices, certificate PDF, data export (holder).
    { name: "records", testMatch: journey("08-records.spec.ts"), dependencies: ["setup"], use: { ...chrome, storageState: auth("holder") } },
    // 9. Staff: runs after the member journeys whose data it reviews.
    { name: "staff", testMatch: journey("09-staff.spec.ts"), dependencies: ["setup", ...MEMBER_DATA_PROJECTS], use: { ...chrome, storageState: auth("staff") } },
    // 10. Public site → portal hand-off (signed out).
    { name: "handoff", testMatch: journey("10-handoff.spec.ts"), dependencies: ["setup"], use: chrome },

    // 11. Every other application packet (expired member) and the reciprocity notice into Arizona (holder).
    { name: "pathways", testMatch: journey("11-every-pathway.spec.ts"), dependencies: ["setup"], use: chrome },

    // Public-page crawl specs (owned separately, e2e/public/**). Signed out, no dependencies.
    { name: "public", testMatch: /e2e\/public\/.*\.spec\.ts$/, use: chrome },

    // Payments-ON suite against the local Stripe stand-in (e2e/payments/**). Run it with
    // scripts/local-stack/e2e-payments.sh, which builds the app with online payment switched on and
    // starts the stand-in. It creates and removes its own accounts, so it has no dependencies; every
    // test skips itself unless E2E_PAYMENTS_ENABLED=true. See docs/ship/15-payments-test.md.
    {
      name: "payments",
      testMatch: /e2e\/payments\/.*\.spec\.ts$/,
      teardown: "payments-cleanup",
      use: chrome,
    },
    // Removes the pay-<label>-<run>@test.local accounts the payments project created.
    { name: "payments-cleanup", testMatch: /e2e\/payments\/.*\.teardown\.ts$/, use: chrome },
  ],
});
