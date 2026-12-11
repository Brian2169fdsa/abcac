import { describe, it, expect } from "vitest";
import {
  firstParam,
  parseVerifyParams,
  decideMode,
  certResultKind,
  clampLimit,
  formatCredDate,
  clientIpFromHeaders,
  checkPublicLookup,
  VERIFY_LOOKUP_RULES,
} from "@/lib/verify-lookup";
import { __resetRateLimitStore } from "@/lib/public-rate-limit";
import type { PublicCredential } from "@/lib/directory";

const CRED: PublicCredential = {
  cert_number: "AZ-CADAC-50403",
  cert_type: "CADAC",
  status: "active",
  issued_date: "2024-05-19",
  expiration_date: "2028-05-19",
  full_name: "Linda Tran",
  last_name: "Tran",
};

describe("firstParam", () => {
  it("trims a single string and handles undefined", () => {
    expect(firstParam("  hi ")).toBe("hi");
    expect(firstParam(undefined)).toBe("");
  });
  it("takes the first element of an array", () => {
    expect(firstParam([" A ", "B"])).toBe("A");
    expect(firstParam([])).toBe("");
  });
});

describe("parseVerifyParams", () => {
  it("extracts and trims cert + name", () => {
    expect(parseVerifyParams({ cert: " AZ-1 ", name: " Linda ", type: " CADAC " })).toEqual({
      cert: "AZ-1",
      name: "Linda",
      type: "CADAC",
    });
  });
  it("defaults missing params to empty strings", () => {
    expect(parseVerifyParams({})).toEqual({ cert: "", name: "", type: "" });
  });
});

describe("decideMode", () => {
  it("returns idle when nothing is searched", () => {
    expect(decideMode({ cert: "", name: "" })).toBe("idle");
  });
  it("prefers cert over name", () => {
    expect(decideMode({ cert: "AZ-1", name: "Linda" })).toBe("cert");
  });
  it("returns name when only a name is given", () => {
    expect(decideMode({ cert: "", name: "Linda" })).toBe("name");
  });
  it("refuses a one-letter or wildcard-only name search", () => {
    expect(decideMode({ cert: "", name: "a" })).toBe("name-too-short");
    expect(decideMode({ cert: "", name: "*" })).toBe("name-too-short");
    expect(decideMode({ cert: "", name: "%%" })).toBe("name-too-short");
  });
});

describe("certResultKind", () => {
  it("not-found when lookup is null (could be unknown OR opted out)", () => {
    expect(certResultKind(null, false)).toBe("not-found");
  });
  it("verified-active when found and valid", () => {
    expect(certResultKind(CRED, true)).toBe("verified-active");
  });
  it("verified-lapsed when found but not currently valid", () => {
    expect(certResultKind(CRED, false)).toBe("verified-lapsed");
  });
});

describe("clampLimit", () => {
  it("clamps into the 1..100 range", () => {
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(500)).toBe(100);
    expect(clampLimit(10)).toBe(10);
  });
  it("falls back for undefined / non-finite", () => {
    expect(clampLimit(undefined)).toBe(10);
    expect(clampLimit(Number.NaN)).toBe(10);
  });
});

describe("formatCredDate", () => {
  it("formats an ISO calendar date without TZ drift", () => {
    expect(formatCredDate("2028-05-19")).toBe("May 19, 2028");
  });
  it("returns an em dash for null/invalid", () => {
    expect(formatCredDate(null)).toBe("—");
    expect(formatCredDate("not-a-date")).toBe("—");
  });
});

describe("public lookup rate limit", () => {
  const h = (map: Record<string, string>) => ({ get: (k: string) => map[k] ?? null });

  it("reads the first forwarded hop, then x-real-ip, then a shared bucket", () => {
    expect(clientIpFromHeaders(h({ "x-forwarded-for": " 1.2.3.4 , 10.0.0.1" }))).toBe("1.2.3.4");
    expect(clientIpFromHeaders(h({ "x-real-ip": "5.6.7.8" }))).toBe("5.6.7.8");
    expect(clientIpFromHeaders(h({}))).toBe("unknown");
  });

  it("blocks an IP after the per-minute allowance and leaves other IPs alone", async () => {
    __resetRateLimitStore();
    const perMinute = VERIFY_LOOKUP_RULES[0].limit;
    const a = h({ "x-forwarded-for": "9.9.9.9" });
    for (let i = 0; i < perMinute; i++) expect((await checkPublicLookup("verify-lookup", a)).ok).toBe(true);
    const blocked = await checkPublicLookup("verify-lookup", a);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect((await checkPublicLookup("verify-lookup", h({ "x-forwarded-for": "8.8.8.8" }))).ok).toBe(true);
    // The directory has its own bucket.
    expect((await checkPublicLookup("directory", a)).ok).toBe(true);
    __resetRateLimitStore();
  });
});
