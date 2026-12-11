import path from "node:path";

/** Base URL of the app under test. Never point this at production. */
export const BASE_URL = (process.env.E2E_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/**
 * One id per `playwright test` invocation. playwright.config.ts sets
 * E2E_RUN_ID in the main process before any worker starts, and workers inherit
 * the environment, so every spec file sees the same value. All data a run
 * creates carries this id, which is how a later journey (staff) finds what an
 * earlier one (member) made, and how reruns stay independent.
 */
export const RUN_ID = process.env.E2E_RUN_ID ?? "local";

/** `E2E <label> <run id>` — the naming convention for everything a run creates. */
export function unique(label: string): string {
  return `E2E ${label} ${RUN_ID}`;
}

/** Everything the suite writes (sign-in states, traces, screenshots, report) lives here; the folder is git-ignored. */
export const OUTPUT_DIR = path.join(__dirname, ".output");

export function authStatePath(role: string): string {
  return path.join(OUTPUT_DIR, "auth", `${role}.json`);
}

/** True unless the suite is told the environment has online payment switched on (it must be off — see SEED-CONTRACT.md). */
export const PAYMENTS_OFF = process.env.E2E_PAYMENTS_ENABLED !== "true";

/** YYYY-MM-DD, `offsetDays` from today (local time). */
export function isoDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
