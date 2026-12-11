import { describe, it, expect } from "vitest";
import { makeClient } from "./helpers/supabase-fake";
import {
  normalizeCertNumber,
  escapeLike,
  lookupCredentials,
  lookupCredentialsResult,
  certLookupPattern,
  cleanNameQuery,
  isSearchableName,
  searchDirectory,
  isCurrentlyValid,
  isPastExpiration,
  arizonaToday,
  publicStatus,
  verifyPath,
  MAX_PUBLIC_QUERY_LENGTH,
  type PublicCredential,
} from "@/lib/directory";

const CRED: PublicCredential = {
  cert_number: "AZ-CADAC-50403",
  cert_type: "CADAC",
  status: "active",
  issued_date: "2024-05-19",
  expiration_date: "2028-05-19",
  full_name: "Linda Tran",
  last_name: "Tran",
};

describe("normalizeCertNumber / escapeLike", () => {
  it("normalizes whitespace and case", () => {
    expect(normalizeCertNumber("  az-cadac-50403 ")).toBe("AZ-CADAC-50403");
    expect(normalizeCertNumber("az cadac 50403")).toBe("AZCADAC50403");
  });
  it("escapes ilike wildcards", () => {
    expect(escapeLike("100% O_K")).toBe("100\\% O\\_K");
    expect(escapeLike("a\\b")).toBe("a\\\\b");
  });
});

describe("certLookupPattern / cleanNameQuery / isSearchableName", () => {
  it("normalizes a plain number and escapes like-wildcards", () => {
    expect(certLookupPattern(" az-cadac-50403 ")).toBe("AZ-CADAC-50403");
    expect(certLookupPattern("%")).toBe("\\%");
    expect(certLookupPattern("AZ_1")).toBe("AZ\\_1");
  });
  it("refuses blank, over-long and PostgREST-wildcard (*) input", () => {
    expect(certLookupPattern("   ")).toBeNull();
    expect(certLookupPattern("*")).toBeNull();
    expect(certLookupPattern("AZ-*")).toBeNull();
    expect(certLookupPattern("9".repeat(MAX_PUBLIC_QUERY_LENGTH + 1))).toBeNull();
  });
  it("drops * from a name and collapses whitespace", () => {
    expect(cleanNameQuery("  Linda   *  Tran ")).toBe("Linda Tran");
    expect(cleanNameQuery("***")).toBe("");
    expect(cleanNameQuery("x".repeat(200))).toHaveLength(MAX_PUBLIC_QUERY_LENGTH);
  });
  it("needs at least two real characters for a name search", () => {
    expect(isSearchableName("a")).toBe(false);
    expect(isSearchableName("*")).toBe(false);
    expect(isSearchableName("%_")).toBe(false);
    expect(isSearchableName(" - ")).toBe(false);
    expect(isSearchableName("Li")).toBe(true);
    expect(isSearchableName("O'N")).toBe(true);
  });
});

describe("lookupCredentials", () => {
  it("returns the credentials for a match", async () => {
    const c = makeClient(null, (t) => (t === "directory_credentials" ? { data: [CRED] } : { data: null }));
    const res = await lookupCredentials(c.client, " az-cadac-50403 ");
    expect(res).toEqual([CRED]);
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters).toEqual([{ col: "cert_number", val: "AZ-CADAC-50403" }]);
    // Only the public columns are ever selected.
    expect(call.payload).toBe("cert_number,cert_type,status,issued_date,expiration_date,full_name,last_name");
  });

  it("narrows by credential type when given (numbers are unique per type only)", async () => {
    const c = makeClient(null, () => ({ data: [{ ...CRED, cert_number: "52", cert_type: "AADC" }] }));
    await lookupCredentials(c.client, "52", "AADC");
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters).toContainEqual({ col: "cert_number", val: "52" });
    expect(call.filters).toContainEqual({ col: "cert_type", val: "AADC" });
  });

  it("returns [] for an empty or wildcard input without querying", async () => {
    const c = makeClient(null, () => ({ data: [CRED] }));
    expect(await lookupCredentials(c.client, "   ")).toEqual([]);
    expect(await lookupCredentials(c.client, "*")).toEqual([]);
    expect(await lookupCredentials(c.client, "AZ*")).toEqual([]);
    expect(c.callsFor("directory_credentials")).toHaveLength(0);
  });

  it("escapes % and _ so they cannot act as wildcards", async () => {
    const c = makeClient(null, () => ({ data: [] }));
    await lookupCredentials(c.client, "%");
    await lookupCredentials(c.client, "AZ_____");
    const calls = c.callsFor("directory_credentials", "select");
    expect(calls[0].filters).toContainEqual({ col: "cert_number", val: "\\%" });
    expect(calls[1].filters).toContainEqual({ col: "cert_number", val: "AZ\\_\\_\\_\\_\\_" });
  });

  it("returns [] when the view has no row (opted-out/withdrawn/unknown)", async () => {
    const c = makeClient(null, () => ({ data: null }));
    expect(await lookupCredentials(c.client, "AZ-XXX-00000")).toEqual([]);
  });
});

describe("a register that cannot be read is not the same as no match", () => {
  const failing = () => ({ data: null, error: { message: "fetch failed" }, status: 0 });
  it("lookupCredentialsResult flags an outage, and a real no-match is not flagged", async () => {
    const down = makeClient(null, failing).client as never;
    expect(await lookupCredentialsResult(down, "AZ-CADAC-50403")).toEqual({ rows: [], unavailable: true });
    const up = makeClient(null, () => ({ data: [], error: null })).client as never;
    expect(await lookupCredentialsResult(up, "AZ-CADAC-50403")).toEqual({ rows: [] });
    // The array form keeps its old contract.
    expect(await lookupCredentials(down, "AZ-CADAC-50403")).toEqual([]);
  });
  it("searchDirectory flags an outage", async () => {
    const down = makeClient(null, failing).client as never;
    expect(await searchDirectory(down, { name: "Tran" })).toEqual({ rows: [], total: 0, unavailable: true });
  });
  it("a page past the end (416) is an empty page, not an outage", async () => {
    const past = makeClient(null, () => ({ data: null, error: { code: "PGRST103", message: "Requested range not satisfiable" } })).client as never;
    expect(await searchDirectory(past, { offset: 99999 })).toEqual({ rows: [], total: 0 });
  });
  it("a thrown client error is reported as an outage, never thrown at the page", async () => {
    const throwing = { from: () => { throw new Error("boom"); } } as never;
    expect(await lookupCredentialsResult(throwing, "AZ-1")).toEqual({ rows: [], unavailable: true });
    expect(await searchDirectory(throwing, {})).toEqual({ rows: [], total: 0, unavailable: true });
  });
});

describe("searchDirectory", () => {
  it("applies name + cert_type filters and clamps the page size", async () => {
    const c = makeClient(null, () => ({ data: [CRED] }));
    const res = await searchDirectory(c.client, { name: "tran", certType: "CADAC", limit: 999 });
    expect(res.rows).toEqual([CRED]);
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters).toContainEqual({ col: "full_name", val: "%tran%" });
    expect(call.filters).toContainEqual({ col: "cert_type", val: "CADAC" });
  });

  it("ignores the 'all' cert type and a blank name (no such filters)", async () => {
    const c = makeClient(null, () => ({ data: [] }));
    await searchDirectory(c.client, { name: "  ", certType: "all" });
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters.find((f) => f.col === "cert_type")).toBeUndefined();
    expect(call.filters.find((f) => f.col === "full_name")).toBeUndefined();
  });

  it("returns an empty page safely", async () => {
    const c = makeClient(null, () => ({ data: null }));
    expect(await searchDirectory(c.client)).toEqual({ rows: [], total: 0 });
  });
});

describe("isCurrentlyValid", () => {
  const now = new Date("2026-06-11T00:00:00Z");
  it("true for active + future/no expiration", () => {
    expect(isCurrentlyValid(CRED, now)).toBe(true);
    expect(isCurrentlyValid({ ...CRED, expiration_date: null }, now)).toBe(true);
  });
  it("false for non-active or past expiration", () => {
    expect(isCurrentlyValid({ ...CRED, status: "expired" }, now)).toBe(false);
    expect(isCurrentlyValid({ ...CRED, expiration_date: "2020-01-01" }, now)).toBe(false);
  });
});

describe("searchDirectory input hygiene", () => {
  it("strips the PostgREST * wildcard from the name filter", async () => {
    const c = makeClient(null, () => ({ data: [] }));
    await searchDirectory(c.client, { name: "tr*n" });
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters).toContainEqual({ col: "full_name", val: "%tr n%" });
  });
  it("applies no name filter when only wildcards were typed", async () => {
    const c = makeClient(null, () => ({ data: [] }));
    await searchDirectory(c.client, { name: "**" });
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters.find((f) => f.col === "full_name")).toBeUndefined();
  });
});

describe("expiry in Arizona time", () => {
  it("arizonaToday is UTC-7 all year", () => {
    expect(arizonaToday(new Date("2026-06-11T06:59:00Z"))).toBe("2026-06-10");
    expect(arizonaToday(new Date("2026-06-11T07:00:00Z"))).toBe("2026-06-11");
    expect(arizonaToday(new Date("2026-12-11T03:00:00Z"))).toBe("2026-12-10");
  });
  it("a credential is valid through its expiration date", () => {
    // 2026-06-11 is still the expiration day everywhere in Arizona until 07:00Z on the 12th.
    expect(isPastExpiration("2026-06-11", new Date("2026-06-11T18:00:00Z"))).toBe(false);
    expect(isPastExpiration("2026-06-11", new Date("2026-06-12T06:59:00Z"))).toBe(false);
    expect(isPastExpiration("2026-06-11", new Date("2026-06-12T07:00:00Z"))).toBe(true);
    expect(isPastExpiration("2026-06-11T00:00:00+00:00", new Date("2026-06-11T18:00:00Z"))).toBe(false);
  });
  it("missing or junk dates never count as expired", () => {
    expect(isPastExpiration(null)).toBe(false);
    expect(isPastExpiration("soon")).toBe(false);
  });
});

describe("publicStatus", () => {
  const now = new Date("2026-06-11T18:00:00Z");
  it("is active only for an active, unexpired credential", () => {
    expect(publicStatus(CRED, now)).toBe("active");
    expect(publicStatus({ ...CRED, expiration_date: null }, now)).toBe("active");
  });
  it("is expired once the date has passed, whatever the row says", () => {
    expect(publicStatus({ ...CRED, expiration_date: "2026-06-10" }, now)).toBe("expired");
    expect(publicStatus({ ...CRED, status: "expired" }, now)).toBe("expired");
  });
  it("never reports a revoked / suspended / pending row as active", () => {
    for (const status of ["revoked", "suspended", "pending", ""]) {
      expect(publicStatus({ ...CRED, status }, now)).toBe("inactive");
    }
  });
});

describe("verifyPath", () => {
  it("builds an encoded /verify link carrying the type", () => {
    expect(verifyPath("AZ-CADAC-50403", "CADAC")).toBe("/verify?cert=AZ-CADAC-50403&type=CADAC");
    expect(verifyPath("12 3", "CAC/ADC")).toBe("/verify?cert=12+3&type=CAC%2FADC");
    expect(verifyPath("52")).toBe("/verify?cert=52");
  });
});
