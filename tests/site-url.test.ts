import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { siteOrigin, siteUrl } from "@/lib/site-url";

const KEYS = ["NEXT_PUBLIC_SITE_URL", "VERCEL_PROJECT_PRODUCTION_URL", "VERCEL_URL"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("siteUrl", () => {
  it("uses NEXT_PUBLIC_SITE_URL and strips trailing slashes", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example.org/";
    expect(siteOrigin()).toBe("https://portal.example.org");
    expect(siteUrl("/account/invoices")).toBe("https://portal.example.org/account/invoices");
    expect(siteUrl()).toBe("https://portal.example.org");
  });

  it("prefers the explicit env var over the Vercel-provided hosts", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example.org";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "prod.example.net";
    process.env.VERCEL_URL = "preview-abc.example.net";
    expect(siteOrigin()).toBe("https://portal.example.org");
  });

  it("falls back to the Vercel production host, then the deployment host (https added)", () => {
    process.env.VERCEL_URL = "preview-abc.example.net";
    expect(siteOrigin()).toBe("https://preview-abc.example.net");
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "prod.example.net";
    expect(siteOrigin()).toBe("https://prod.example.net");
  });

  it("falls back to the local dev origin only when nothing is configured", () => {
    expect(siteOrigin()).toBe("http://localhost:3000");
    process.env.NEXT_PUBLIC_SITE_URL = "   ";
    expect(siteOrigin()).toBe("http://localhost:3000");
  });

  it("ignores an unusable value instead of emitting a broken link", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "javascript:alert(1)";
    process.env.VERCEL_URL = "preview-abc.example.net";
    expect(siteOrigin()).toBe("https://preview-abc.example.net");
  });

  it("never builds a link that leaves the site", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example.org";
    expect(siteUrl("//evil.example/x")).toBe("https://portal.example.org");
    expect(siteUrl("https://evil.example/x")).toBe("https://portal.example.org");
    expect(siteUrl("/\\evil.example")).toBe("https://portal.example.org");
  });
});
