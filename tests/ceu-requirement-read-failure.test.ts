// ABCAC — a CEU requirement that could not be READ is never reported as a
// requirement ABCAC has not PUBLISHED.
//
// ── The defect ──────────────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query: `{ data: null, error }`, nothing thrown.
// So `const schedules = (scheduleRes.data as CertSchedule[]) ?? [];` turns an
// unreadable `cert_schedules` into an empty list, `computeCompliance` reports
// status "unknown", and /account/ceus printed, in ABCAC's own voice:
//
//   "ABCAC has not published the renewal requirement for your credential yet"
//
// directly above its own amber banner admitting the page could not be read.
// /account/renewals did the same thing in its CEU-readiness badge
// ("Requirement not yet set"). And one read earlier, a failed `certifications`
// read empties the credential list, so governingCredential() reports standing
// "none" and both pages told a CAC holder they hold no ABCAC credential — and
// /account/renewals sent them to file a NEW initial application.
//
// This is not hypothetical. Migration 066 adds three of the columns
// CERT_SCHEDULE_SELECT asks for and is UNAPPLIED in production, so the
// cert_schedules read fails for all ~288 live members right now.
//
// The team had already decided this sentence must not appear wrongly: the
// comment at src/app/(portal)/account/ceus/page.tsx fixed a DIFFERENT cause of
// it (an active-only certifications read, which showed it to the ~144 members
// whose credential is recorded expired). This file closes the remaining cause
// and pins BOTH: the genuinely-unpublished and no-credential sentences are
// still printed where they are true, because they are facts the member needs.
//
// No jsdom, no react-testing-library (project rule): each page is an async
// server component, invoked as the plain function it is, and the element tree
// it returns is walked for the strings it would print — the same harness as
// tests/member-silent-failures.test.ts.
//
// Every id and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";

/** Synthetic signed-in member. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000003";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import { MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import {
  requirementClaim,
  claimIsScored,
  CREDENTIALS_UNAVAILABLE_NOTE,
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNAVAILABLE_NOTE,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT } from "@/lib/schedules";

import AccountDashboardPage from "@/app/(portal)/account/page";
import CeusPage from "@/app/(portal)/account/ceus/page";
import RenewalsPage from "@/app/(portal)/account/renewals/page";

// ── The sentences at issue ─────────────────────────────────────────────────

/** False when nobody could read the schedule table. */
const BLAMES_ABCAC = /ABCAC has not published the renewal requirement/i;
/** False when nobody could read the certifications table. */
const DENIES_CREDENTIAL = /You do not hold an ABCAC credential yet/i;
const DENIES_ACTIVE_CERT = /You have no active certifications at this time/i;
const OFFERS_INITIAL_APPLICATION = /Ready to get certified\?/i;
const REQUIREMENT_NOT_SET_BADGE = /Requirement not yet set/i;
const NO_CREDENTIAL_BADGE = /No credential to renew yet/i;
const DENIES_CEU_RECORDS = /No CEU records yet/i;
/** A printed score: "N / not set" or the "not set" requirement label. */
const PRINTS_UNSET_FIGURE = /not set/i;

/** A real PostgREST failure shape; its message must never reach a member. */
const PG_MESSAGE = 'column cert_schedules.ceu_in_service_max does not exist';
const dbError = () => ({
  code: "42703",
  message: PG_MESSAGE,
  details: `Failing statement: select ${CERT_SCHEDULE_SELECT} from cert_schedules`,
  hint: null,
});
const DB_WORDS = /does not exist|Failing statement|42703|PGRST|relation "/i;

// ── Rows ───────────────────────────────────────────────────────────────────

/** An active CAC — the credential whose 40/3/3 schedule ABCAC HAS published. */
const ACTIVE_CAC = {
  id: "00000000-0000-4000-8000-00000000000a",
  member_id: MEMBER_ID,
  cert_type: "CAC",
  cert_number: "CAC-0000",
  status: "active",
  expiration_date: "2027-06-30",
  sync_enabled: false,
};

/** CPRS-A: migration 066 inserts the row with every CEU requirement NULL. */
const CPRS_A_ROW = {
  credential_type: "CPRS-A",
  renewal_cycle_months: 24,
  ceu_total_required: null,
  ceu_ethics_required: null,
  ceu_cultural_required: null,
  ceu_clinical_supervision_required: null,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: false,
  grace_period_days: 0,
};

const CAC_ROW = {
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  ceu_clinical_supervision_required: 0,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

const APPROVED_HOUR = {
  id: "00000000-0000-4000-8000-00000000000b",
  member_id: MEMBER_ID,
  course_name: "Synthetic course",
  provider: "Example Provider",
  hours: 4,
  category: "General",
  completion_date: "2026-01-15",
  status: "approved",
};

// ── Harness ────────────────────────────────────────────────────────────────

/** Every string the returned element tree would print. */
function printedStrings(node: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 80 || node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) printedStrings(child, out, depth + 1);
    return out;
  }
  if (typeof node === "object") {
    const element = node as { props?: Record<string, unknown> };
    if (element.props) {
      for (const value of Object.values(element.props)) printedStrings(value, out, depth + 1);
      return out;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value !== "function") printedStrings(value, out, depth + 1);
    }
  }
  return out;
}

type MemberPage = (props: never) => Promise<unknown>;

/** Every table empty unless `resolve` says otherwise; nothing fails by default. */
function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
}

async function printedBy(
  page: MemberPage,
  resolve: (table: string, op: Op) => QueryResult,
): Promise<string> {
  active = client(resolve);
  return printedStrings(await page({} as never)).join("\u0000");
}

/** The production shape today: the schedule read fails, everything else works. */
const scheduleUnreadable = (rows: {
  certs?: unknown[];
  ceus?: unknown[];
}): ((table: string, op: Op) => QueryResult) => (table) => {
  if (table === "cert_schedules") return { error: dbError() };
  if (table === "certifications") return { data: rows.certs ?? [ACTIVE_CAC] };
  if (table === "ceu_records") return { data: rows.ceus ?? [APPROVED_HOUR] };
  return {};
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ── The decision, in the one interpreter ───────────────────────────────────

describe("requirementClaim — the fourth state outranks the other three", () => {
  it("a failed read is 'unavailable', whatever the emptied data then implies", () => {
    // Exactly the production shape: the schedule read failed, so the derived
    // values say "unknown" and (with certifications also empty) "none". Both
    // are artefacts of the failure and neither may be believed.
    expect(requirementClaim({ readFailed: true, standing: "none", status: "unknown" })).toBe(
      "unavailable",
    );
    expect(requirementClaim({ readFailed: true, standing: "active", status: "unknown" })).toBe(
      "unavailable",
    );
    expect(requirementClaim({ readFailed: true, standing: "active", status: "compliant" })).toBe(
      "unavailable",
    );
  });

  it("keeps the three true states exactly as they were", () => {
    expect(requirementClaim({ readFailed: false, standing: "none", status: "unknown" })).toBe(
      "no-credential",
    );
    expect(requirementClaim({ readFailed: false, standing: "active", status: "unknown" })).toBe(
      "unpublished",
    );
    expect(requirementClaim({ readFailed: false, standing: "expired", status: "unknown" })).toBe(
      "unpublished",
    );
    expect(requirementClaim({ readFailed: false, standing: "active", status: "behind" })).toBe(
      "published",
    );
    expect(requirementClaim({ readFailed: false, standing: "expired", status: "compliant" })).toBe(
      "published",
    );
  });

  it("only a published requirement may be scored", () => {
    expect(claimIsScored("published")).toBe(true);
    expect(claimIsScored("unavailable")).toBe(false);
    expect(claimIsScored("unpublished")).toBe(false);
    expect(claimIsScored("no-credential")).toBe(false);
  });

  it("the unavailable copy refuses both false readings by name, and quotes no figure", () => {
    expect(REQUIREMENT_UNAVAILABLE_NOTE).toMatch(/could not load/i);
    expect(REQUIREMENT_UNAVAILABLE_NOTE).toMatch(/not a statement that ABCAC has published no/i);
    expect(REQUIREMENT_UNAVAILABLE_NOTE).toMatch(/or that you hold no credential/i);
    expect(REQUIREMENT_UNAVAILABLE_NOTE).not.toMatch(/\d/);
    expect(CREDENTIALS_UNAVAILABLE_NOTE).toMatch(/not a statement that you hold none/i);
    expect(CREDENTIALS_UNAVAILABLE_NOTE).not.toMatch(/\d/);
  });
});

// ── /account/ceus ──────────────────────────────────────────────────────────

describe("/account/ceus with an unreadable cert_schedules (production today)", () => {
  it("does not blame ABCAC for a read it could not make", async () => {
    const printed = await printedBy(CeusPage as MemberPage, scheduleUnreadable({}));
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toMatch(BLAMES_ABCAC);
  });

  it("says instead that the requirement could not be loaded", async () => {
    const printed = await printedBy(CeusPage as MemberPage, scheduleUnreadable({}));
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_NOTE);
  });

  it("prints no score — not even '0 / not set'", async () => {
    const printed = await printedBy(CeusPage as MemberPage, scheduleUnreadable({}));
    expect(printed).not.toMatch(PRINTS_UNSET_FIGURE);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });

  it("leaks no Postgres text", async () => {
    const printed = await printedBy(CeusPage as MemberPage, scheduleUnreadable({}));
    expect(printed).not.toContain(PG_MESSAGE);
    expect(printed).not.toMatch(DB_WORDS);
  });

  it("still lists the member's own logged hours", async () => {
    const printed = await printedBy(CeusPage as MemberPage, scheduleUnreadable({}));
    expect(printed).toContain("Synthetic course");
  });
});

describe("/account/ceus with an unreadable certifications table", () => {
  const resolve = (table: string): QueryResult => {
    if (table === "certifications") return { error: dbError() };
    if (table === "cert_schedules") return { data: [CAC_ROW] };
    if (table === "ceu_records") return { data: [APPROVED_HOUR] };
    return {};
  };

  it("does not tell the member they hold no credential", async () => {
    const printed = await printedBy(CeusPage as MemberPage, resolve);
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toMatch(DENIES_CREDENTIAL);
    expect(printed).not.toMatch(BLAMES_ABCAC);
  });
});

describe("/account/ceus with an unreadable ceu_records table", () => {
  it("does not report the member has logged nothing", async () => {
    const printed = await printedBy(CeusPage as MemberPage, (table) => {
      if (table === "ceu_records") return { error: dbError() };
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      return {};
    });
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toMatch(DENIES_CEU_RECORDS);
  });
});

describe("/account/ceus keeps the sentences that are TRUE", () => {
  it("an active holder of a credential ABCAC really has not scheduled still reads it", async () => {
    // Nothing failed. CPRS-A's row exists with every requirement NULL — the one
    // state where "ABCAC has not published it yet" is the truth.
    const printed = await printedBy(CeusPage as MemberPage, (table) => {
      if (table === "certifications")
        return { data: [{ ...ACTIVE_CAC, cert_type: "CPRS-A" }] };
      if (table === "cert_schedules") return { data: [CPRS_A_ROW] };
      return {};
    });
    expect(printed).toMatch(BLAMES_ABCAC);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_NOTE);
  });

  it("a member with nothing on file still reads that they hold no credential", async () => {
    const printed = await printedBy(CeusPage as MemberPage, (table) => {
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      return {};
    });
    expect(printed).toMatch(DENIES_CREDENTIAL);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_NOTE);
  });

  it("a member with a genuinely empty CEU log still reads that", async () => {
    const printed = await printedBy(CeusPage as MemberPage, (table) => {
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      return {};
    });
    expect(printed).toMatch(DENIES_CEU_RECORDS);
  });

  it("a published requirement is still scored", async () => {
    const printed = await printedBy(CeusPage as MemberPage, (table) => {
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      return {};
    });
    expect(printed).toContain("40");
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(printed).not.toMatch(BLAMES_ABCAC);
  });
});

// ── /account/renewals ──────────────────────────────────────────────────────

describe("/account/renewals with an unreadable cert_schedules (production today)", () => {
  it("does not badge the requirement 'not yet set'", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, scheduleUnreadable({}));
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toMatch(REQUIREMENT_NOT_SET_BADGE);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_NOTE);
  });

  it("prints no score and no Postgres text", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, scheduleUnreadable({}));
    expect(printed).not.toMatch(PRINTS_UNSET_FIGURE);
    expect(printed).not.toContain(PG_MESSAGE);
    expect(printed).not.toMatch(DB_WORDS);
  });
});

describe("/account/renewals with an unreadable certifications table", () => {
  const resolve = (table: string): QueryResult => {
    if (table === "certifications") return { error: dbError() };
    if (table === "cert_schedules") return { data: [CAC_ROW] };
    if (table === "ceu_records") return { data: [APPROVED_HOUR] };
    return {};
  };

  it("does not say the member holds no credential, and does not offer a new initial application", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, resolve);
    expect(printed).toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toMatch(NO_CREDENTIAL_BADGE);
    expect(printed).not.toMatch(DENIES_ACTIVE_CERT);
    expect(printed).not.toMatch(OFFERS_INITIAL_APPLICATION);
    expect(printed).toContain(CREDENTIALS_UNAVAILABLE_NOTE);
  });
});

describe("/account/renewals keeps the sentences that are TRUE", () => {
  it("a member with nothing on file is still told so, and still offered an application", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, (table) =>
      table === "cert_schedules" ? { data: [CAC_ROW] } : {},
    );
    expect(printed).toMatch(NO_CREDENTIAL_BADGE);
    expect(printed).toMatch(DENIES_ACTIVE_CERT);
    expect(printed).toMatch(OFFERS_INITIAL_APPLICATION);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toContain(CREDENTIALS_UNAVAILABLE_NOTE);
  });

  it("an active holder of an unscheduled credential is still badged 'not yet set'", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, (table) => {
      if (table === "certifications") return { data: [{ ...ACTIVE_CAC, cert_type: "CPRS-A" }] };
      if (table === "cert_schedules") return { data: [CPRS_A_ROW] };
      return {};
    });
    expect(printed).toMatch(REQUIREMENT_NOT_SET_BADGE);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_NOTE);
  });

  it("a published requirement is still scored", async () => {
    const printed = await printedBy(RenewalsPage as MemberPage, (table) => {
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "cert_schedules") return { data: [CAC_ROW] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      return {};
    });
    expect(printed).toContain("40");
    expect(printed).not.toMatch(REQUIREMENT_NOT_SET_BADGE);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});

// ── /account (the dashboard) ───────────────────────────────────────────────
//
// The dashboard already had the right idea — it keeps a dedicated
// `schedulesUnavailable` flag and its banner says "could not load" — but its
// "CEUs Completed" tile still fell through to "Requirement not yet set by
// ABCAC" on that same failed read, one route away from the two pages above.

describe("/account with an unreadable cert_schedules", () => {
  it("the CEUs tile does not blame ABCAC for a read it could not make", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, (table) => {
      if (table === "cert_schedules") return { error: dbError() };
      if (table === "certifications") return { data: [ACTIVE_CAC] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      if (table === "profiles") return { data: { id: MEMBER_ID, first_name: "Test", last_name: "Member" } };
      return {};
    });
    expect(printed).toMatch(/could not load ABCAC/i);
    expect(printed).not.toMatch(/Requirement not yet set by ABCAC/i);
    expect(printed).toContain(REQUIREMENT_UNAVAILABLE_LABEL);
    // No denominator to score against, so no "4 / not set" either.
    expect(printed).not.toMatch(/4 \/ not set/);
  });

  it("an active holder of an unscheduled credential still reads that ABCAC has not set it", async () => {
    const printed = await printedBy(AccountDashboardPage as MemberPage, (table) => {
      if (table === "cert_schedules") return { data: [CPRS_A_ROW] };
      if (table === "certifications") return { data: [{ ...ACTIVE_CAC, cert_type: "CPRS-A" }] };
      if (table === "ceu_records") return { data: [APPROVED_HOUR] };
      if (table === "profiles") return { data: { id: MEMBER_ID, first_name: "Test", last_name: "Member" } };
      return {};
    });
    expect(printed).toMatch(/Requirement not yet set by ABCAC/i);
    expect(printed).not.toContain(REQUIREMENT_UNAVAILABLE_LABEL);
  });
});
