import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lapsedCredentials, noActiveCredentialState } from "@/app/(portal)/account/renewals/lapsed";
import { insightNextStep, RENEWAL_HREF } from "@/app/(portal)/account/dashboard-standing";

const cert = (id: string, status: string, expiration_date: string | null = null) => ({
  id, status, expiration_date, cert_type: "CADAC", cert_number: `N-${id}`,
});

describe("lapsedCredentials", () => {
  it("returns only expired credentials, most recently expired first, undated last", () => {
    const list = lapsedCredentials([
      cert("a", "expired", "2024-03-01"),
      cert("b", "active", "2027-01-01"),
      cert("c", "expired", null),
      cert("d", "expired", "2026-09-12"),
      cert("e", "suspended", "2025-01-01"),
    ]);
    expect(list.map((c) => c.id)).toEqual(["d", "a", "c"]);
  });

  it("tolerates no rows", () => {
    expect(lapsedCredentials(null)).toEqual([]);
    expect(lapsedCredentials(undefined)).toEqual([]);
  });
});

describe("noActiveCredentialState", () => {
  it("former holder: lists the lapsed credential and gives the dashboard's renewal step", () => {
    const state = noActiveCredentialState({ certs: [cert("x", "expired", "2026-09-12")] });
    expect(state.standing).toBe("lapsed");
    expect(state.lapsed.map((c) => c.expiration_date)).toEqual(["2026-09-12"]);
    // Exactly what the dashboard insight says — the two pages cannot disagree.
    expect(state.nextStep).toEqual(insightNextStep({ standing: "lapsed" }));
    expect(state.nextStep).toMatchObject({ kind: "renew", href: RENEWAL_HREF, text: "Your previous ABCAC credential has expired." });
  });

  it("former_holder profile with no certification rows is still lapsed", () => {
    const state = noActiveCredentialState({ certs: [], profileCertStatus: "former_holder" });
    expect(state.standing).toBe("lapsed");
    expect(state.lapsed).toEqual([]);
    expect(state.nextStep?.kind).toBe("renew");
  });

  it("former holder with a renewal already filed is pointed at that application, not told to start again", () => {
    const filed = noActiveCredentialState({ certs: [cert("x", "expired", "2026-09-12")], certApplicationStatus: "under_review" });
    expect(filed.nextStep).toMatchObject({ kind: "application", href: "/account/applications" });
    expect(filed.nextStep?.text).toContain("renewal application is with ABCAC");
    const draft = noActiveCredentialState({ certs: [cert("x", "expired", "2026-09-12")], certApplicationStatus: "draft" });
    expect(draft.nextStep).toMatchObject({ kind: "application" });
  });

  it("never-certified member keeps the original empty state (no lapsed list, no step)", () => {
    expect(noActiveCredentialState({ certs: [], profileCertStatus: "applying" })).toEqual({ standing: "none", lapsed: [], nextStep: null });
    expect(noActiveCredentialState({ certs: null })).toEqual({ standing: "none", lapsed: [], nextStep: null });
  });

  it("active holder is reported as active with nothing lapsed to show", () => {
    const state = noActiveCredentialState({ certs: [cert("a", "active", "2027-01-01"), cert("b", "expired", "2024-01-01")] });
    expect(state).toEqual({ standing: "active", lapsed: [], nextStep: null });
  });
});

describe("portal pages link straight to the destination", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("renewals and applications pages do not link to redirect-only routes", () => {
    for (const file of ["src/app/(portal)/account/renewals/page.tsx", "src/app/(portal)/account/applications/page.tsx"]) {
      const source = read(file);
      expect(source).not.toMatch(/href="\/account\/(apply|renew)"/);
      expect(source).not.toMatch(/href="\/account\/forms"/);
    }
  });

  it("renewals page offers one renewal action per credential", () => {
    const source = read("src/app/(portal)/account/renewals/page.tsx");
    expect(source).not.toContain("Submit recertification");
    expect(source.match(/Start Renewal/g)?.length).toBe(2); // desktop table + mobile card
  });

  it("testing page does not silently truncate the request list", () => {
    const source = read("src/app/(portal)/account/testing/page.tsx");
    expect(source).not.toContain(".limit(10)");
    expect(source).toContain("REQUEST_LIST_CAP + 1");
    expect(source).toContain("most recent requests");
  });
});
