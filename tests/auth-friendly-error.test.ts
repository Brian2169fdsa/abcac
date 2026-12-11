import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTH_DEACTIVATED_MESSAGE,
  AUTH_GENERIC_MESSAGE,
  AUTH_UNREACHABLE_MESSAGE,
  friendlyAuthError,
  isNetworkFailure,
} from "@/lib/auth/friendly-error";

describe("friendlyAuthError", () => {
  it.each([
    ["code", { code: "user_banned", message: "User is banned", status: 400 }],
    ["message only", { message: "User is banned" }],
  ])("tells a deactivated member what happened and who to contact (%s)", (_label, error) => {
    expect(friendlyAuthError(error)).toBe(AUTH_DEACTIVATED_MESSAGE);
    expect(AUTH_DEACTIVATED_MESSAGE).not.toMatch(/banned/i);
  });

  it.each([
    ["Chrome", new TypeError("Failed to fetch")],
    ["Firefox", new TypeError("NetworkError when attempting to fetch resource.")],
    ["Safari", new TypeError("Load failed")],
    ["supabase-js returned error", { name: "AuthRetryableFetchError", message: "Failed to fetch", status: 0 }],
    ["plain object", { message: "TypeError: Failed to fetch" }],
    ["string", "NetworkError when attempting to fetch resource."],
  ])("maps a network failure (%s) to the plain message", (_label, error) => {
    expect(isNetworkFailure(error)).toBe(true);
    expect(friendlyAuthError(error)).toBe(AUTH_UNREACHABLE_MESSAGE);
  });

  it.each([
    "Invalid login credentials",
    "Email not confirmed",
    "Email rate limit exceeded",
    "For security purposes, you can only request this after 42 seconds.",
    "User already registered",
  ])("keeps the specific message %j unchanged", (message) => {
    expect(isNetworkFailure({ name: "AuthApiError", message, status: 400 })).toBe(false);
    expect(friendlyAuthError({ name: "AuthApiError", message, status: 400 })).toBe(message);
    expect(friendlyAuthError(new Error(message))).toBe(message);
  });

  it("falls back to the generic line when there is nothing usable", () => {
    for (const value of [null, undefined, {}, { message: "" }, "", 42]) {
      expect(friendlyAuthError(value)).toBe(AUTH_GENERIC_MESSAGE);
    }
  });

  it("never shows the raw browser text", () => {
    expect(AUTH_UNREACHABLE_MESSAGE).not.toMatch(/fetch|NetworkError|Load failed/i);
  });
});

describe("sign-in pages", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const routes = ["login", "signup", "forgot", "reset-password"];

  it.each(routes)("/%s routes auth errors through friendlyAuthError", (route) => {
    const source = read(`src/app/${route}/page.tsx`);
    expect(source).toContain("friendlyAuthError(");
    expect(source).not.toContain("setError(error.message)");
  });

  it.each([
    ["login", "Sign in"],
    ["signup", "Create account"],
    ["forgot", "Reset password"],
    ["reset-password", "Set a new password"],
  ])("/%s has its own document title and a main landmark", (route, title) => {
    const layout = read(`src/app/${route}/layout.tsx`);
    expect(layout).toContain(`title: "${title}"`);
    expect(layout).toMatch(/<main id="main">/);
  });

  it("no longer tells people an email link must be opened in a particular browser", () => {
    expect(read("src/app/login/page.tsx")).not.toMatch(/different browser|same browser/);
  });
});
