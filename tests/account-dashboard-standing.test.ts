import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  insightNextStep,
  lapsedExpiration,
  memberStanding,
  nextRenewalCard,
  RENEWAL_HREF,
} from "@/app/(portal)/account/dashboard-standing";
import { buildMemberPlan } from "@/lib/member-plan";
import { computeCompliance } from "@/lib/ceu-compliance";

const cert = (status: string, expiration_date: string | null = null) => ({ status, expiration_date });

describe("memberStanding", () => {
  it("is active when any credential is active, even next to an expired one", () => {
    expect(memberStanding([cert("expired", "2024-01-01"), cert("active", "2027-01-01")])).toBe("active");
    expect(memberStanding([cert("active")], "former_holder")).toBe("active");
  });

  it("is lapsed for an expired credential or a former_holder profile with nothing active", () => {
    expect(memberStanding([cert("expired", "2026-09-12")])).toBe("lapsed");
    expect(memberStanding([], "former_holder")).toBe("lapsed");
    expect(memberStanding(null, "former_holder")).toBe("lapsed");
  });

  it("is none for an applicant or exam candidate", () => {
    expect(memberStanding([])).toBe("none");
    expect(memberStanding(undefined, "applying")).toBe("none");
    expect(memberStanding([cert("pending"), cert("revoked")], null)).toBe("none");
  });
});

describe("lapsedExpiration", () => {
  it("returns the most recent expiration among expired credentials only", () => {
    expect(
      lapsedExpiration([cert("expired", "2024-03-01"), cert("expired", "2026-09-12"), cert("active", "2028-01-01"), cert("expired", null)]),
    ).toBe("2026-09-12");
    expect(lapsedExpiration([cert("active", "2028-01-01")])).toBeNull();
    expect(lapsedExpiration(null)).toBeNull();
  });
});

describe("nextRenewalCard", () => {
  it("shows the due month and days left for an active credential", () => {
    expect(nextRenewalCard({ standing: "active", primaryDue: { date: "2027-02-09", days: 60 } })).toEqual({
      value: "Feb 2027",
      sub: "60 days remaining",
    });
    expect(nextRenewalCard({ standing: "active", primaryDue: { date: "2026-11-15", days: -26 } }).sub).toBe("Past due");
    expect(nextRenewalCard({ standing: "active", primaryDue: null })).toEqual({ value: "—", sub: "No expiration set" });
  });

  it("points a former holder at renewal, never at a first application", () => {
    const card = nextRenewalCard({ standing: "lapsed", lapsedOn: "2026-09-12" });
    expect(card).toEqual({
      value: "Overdue",
      sub: "Expired Sep 12, 2026 — start a renewal to reinstate",
      href: RENEWAL_HREF,
    });
    expect(card.sub).not.toMatch(/apply/i);

    const noDate = nextRenewalCard({ standing: "lapsed", lapsedOn: null });
    expect(noDate.value).toBe("Overdue");
    expect(noDate.sub).toBe("Certification expired — start a renewal to reinstate");
    expect(noDate.href).toBe(RENEWAL_HREF);
  });

  it("sends a former holder to the same place as the Next Steps plan", () => {
    const steps = buildMemberPlan({
      profileCompleteness: 100,
      accountStatus: "none",
      certifications: [{ cert_type: "CAC", status: "expired", expiration_date: "2026-09-12" }],
      ceuCompliance: computeCompliance([]),
      missingDocuments: 0,
      formerHolder: true,
    });
    const renew = steps.find((s) => s.title === "Renew your lapsed certification");
    expect(renew?.href).toBe(RENEWAL_HREF);
    expect(nextRenewalCard({ standing: "lapsed" }).href).toBe(renew?.href);
  });

  it("keeps 'apply first' for someone who has never been certified, with no link", () => {
    expect(nextRenewalCard({ standing: "none" })).toEqual({ value: "—", sub: "Apply for certification first" });
  });
});

describe("insightNextStep", () => {
  it("is null for a holder of an active credential (they get the CEU cycle insight)", () => {
    expect(insightNextStep({ standing: "active" })).toBeNull();
    expect(
      insightNextStep({ standing: "active", certApplicationStatus: "draft", testingRequests: [{ status: "awaiting_payment" }] }),
    ).toBeNull();
  });

  it("never mentions a CEU cycle or hour target to a member without an active credential", () => {
    const cases = [
      insightNextStep({ standing: "none" }),
      insightNextStep({ standing: "none", testingRequests: [{ status: "awaiting_payment" }] }),
      insightNextStep({ standing: "none", testingRequests: [{ status: "processing" }] }),
      insightNextStep({ standing: "none", certApplicationStatus: "draft" }),
      insightNextStep({ standing: "none", certApplicationStatus: "under_review" }),
      insightNextStep({ standing: "lapsed" }),
      insightNextStep({ standing: "lapsed", certApplicationStatus: "submitted" }),
    ];
    for (const step of cases) {
      expect(step).not.toBeNull();
      expect(step!.text).not.toMatch(/CEU|hours? from|cycle/i);
      expect(step!.href.startsWith("/account/")).toBe(true);
      expect(step!.cta.length).toBeGreaterThan(0);
    }
  });

  it("applicant with nothing filed: start an application", () => {
    expect(insightNextStep({ standing: "none" })).toMatchObject({ kind: "apply", href: "/account/certification" });
    // A rejected or approved-but-not-issued application does not hide the way forward.
    expect(insightNextStep({ standing: "none", certApplicationStatus: "rejected" })?.kind).toBe("apply");
  });

  it("exam candidate awaiting payment: exam registration, ahead of an application in review", () => {
    const step = insightNextStep({
      standing: "none",
      certApplicationStatus: "submitted",
      testingRequests: [{ status: "cancelled" }, { status: "awaiting_payment" }],
    });
    expect(step).toMatchObject({ kind: "exam", href: "/account/testing" });
    expect(step?.text).toContain("awaiting payment");
  });

  it("exam request already with ABCAC: exam registration with its status", () => {
    const step = insightNextStep({ standing: "none", testingRequests: [{ status: "processing" }] });
    expect(step).toMatchObject({ kind: "exam", href: "/account/testing" });
    expect(step?.text).toContain("ABCAC is pre-registering you");
  });

  it("ignores cancelled exam requests", () => {
    expect(insightNextStep({ standing: "none", testingRequests: [{ status: "cancelled" }, { status: null }] })?.kind).toBe("apply");
  });

  it("draft application: finish it; sent application: follow it", () => {
    expect(insightNextStep({ standing: "none", certApplicationStatus: "draft" })).toMatchObject({
      kind: "application",
      href: "/account/applications",
      cta: "Open your application",
    });
    for (const status of ["submitted", "in_review", "under_review", "pending_payment"]) {
      expect(insightNextStep({ standing: "none", certApplicationStatus: status })).toMatchObject({
        kind: "application",
        href: "/account/applications",
      });
    }
  });

  it("former holder: renew, with the banner's wording and the renewal link", () => {
    const step = insightNextStep({ standing: "lapsed" });
    expect(step).toMatchObject({ kind: "renew", href: RENEWAL_HREF });
    expect(`${step?.text} ${step?.cta}.`).toBe(
      "Your previous ABCAC credential has expired. Start a renewal from the Certification tab to reinstate it.",
    );
    // An old decided application does not change that.
    expect(insightNextStep({ standing: "lapsed", certApplicationStatus: "approved" })?.kind).toBe("renew");
  });

  it("former holder who already filed a renewal is not told to start another", () => {
    const step = insightNextStep({ standing: "lapsed", certApplicationStatus: "under_review" });
    expect(step).toMatchObject({ kind: "application", href: "/account/applications" });
    expect(step?.text).toContain("renewal application");
  });
});

// ── Dates shown to people use a named format, never the server's default ─────

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe("portal and admin dates", () => {
  const ROOT = join(__dirname, "..", "src", "app");

  it("no page calls toLocaleDateString() / toLocaleTimeString() without a locale and options", () => {
    const offenders: string[] = [];
    for (const group of ["(portal)", "(admin)"]) {
      for (const file of walk(join(ROOT, group))) {
        const src = readFileSync(file, "utf8");
        if (/\.toLocale(Date|Time)String\(\s*\)/.test(src)) offenders.push(file.slice(ROOT.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the exam registration page formats its dates with the shared formatter", () => {
    const src = readFileSync(join(ROOT, "(portal)", "account", "testing", "page.tsx"), "utf8");
    expect(src).toContain("`Submitted ${formatBusinessDate(request.submitted_at)}`");
    expect(src).toContain("`Started ${formatBusinessDate(request.created_at)}`");
  });
});
