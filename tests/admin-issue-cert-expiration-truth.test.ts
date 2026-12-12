// ABCAC — the Issue Certification form must not WRITE an expiration date it
// could not compute.
//
// ── The defect ──────────────────────────────────────────────────────────────
// /admin/members/[id] built `scheduleMonths` from its `cert_schedules` read and
// handed it to the Issue Certification form. supabase-js RESOLVES a failed
// query — `const { data } = await sb.from("cert_schedules").select(...)` throws
// nothing, discards the `error` and leaves `data` NULL, and postgrest-js only
// throws under `throwOnError`, which this repo never sets, so an enclosing
// try/catch never saw it either — so a failed read and an empty table arrived
// identically and `Object.fromEntries` built `{}` from either one.
//
// The form's quick-issue shortcut then filled the expiration date from
// `scheduleMonths[certType] ?? 24`. Staff clicked "Issue CAC (initial)", read
// "Fills the credential, issue date, and expiration below from that
// application. Confirm the certificate number, then issue.", confirmed the
// number and issued — and a real member's credential took an expiration date
// computed from a guess, with nothing on the screen saying so.
//
// That is worse than the empty states this page has already been fixed for,
// because it is a WRITE: the form inserts the certifications row itself (there
// is no server action, and nothing downstream recomputes the date), and that
// date then drives renewal reminders, lapse calculations and CEU requirements
// for the rest of the credential's life.
//
// ── What is pinned, in BOTH directions ──────────────────────────────────────
// Refusing to make a true statement is as much a bug as making a false one, so
// every claim here is asserted twice:
//
//   • an unreadable cycle prefills NOTHING and blocks the write — and
//   • a published, readable cycle still prefills its own figure, and
//   • a credential ABCAC has genuinely published NO cycle for still gets the
//     24-month default it has always had, with no refusal and no notice.
//
// The third is the one that catches a BLANKET guard — one that refuses whenever
// no cycle is found, rather than only when the read did not answer. Mutating
// `renewalCycleUnreadable` into "no entry for this credential" has to fail a
// test, or the distinction this file exists for is not pinned at all.
//
// ── Test-design traps this file avoids ──────────────────────────────────────
// 1. The form is a client component whose write gate calls a hook, so it can
//    never render in this environment (node only, no jsdom, no
//    react-testing-library — project rule). The decision is therefore in pure
//    exported functions, which are tested as functions; the one value that can
//    only ever reach the form as a PROP is asserted on the prop, deliberately
//    and with a comment saying so.
// 2. page.tsx and issue-cert-form.tsx both explain this defect at length and
//    quote the strings at issue, so every source assertion runs over
//    `blankComments()` and cannot be satisfied by a comment.
// 3. `console.error` JSON-escapes the quotes in `relation "public.x"`, so every
//    log fragment asserted here is unquoted on purpose.
//
// Every id, name, figure and row below is synthetic. No real member data
// appears anywhere in this file.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";

// The pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { deepCollapsedAsync, deepCollapsedStrictAsync, findElement } from "./helpers/element-walk";

const MEMBER_ID = "00000000-0000-4000-8000-0000000000a1";

let active: FakeClient;
/** Everything the page sent to console.error during one render. */
let logged: string[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import {
  DEFAULT_RENEWAL_CYCLE_MONTHS,
  EXPIRATION_NOT_COMPUTED_NOTE,
  IssueCertForm,
  issueBlockedReason,
  prefillExpiration,
  RENEWAL_CYCLE_UNREADABLE_NOTE,
  renewalCycleUnreadable,
  type RenewalCycleRead,
} from "@/components/admin/issue-cert-form";
import { SURFACE_LABELS } from "@/lib/admin-read-truth";

import AdminMemberPage from "@/app/(admin)/admin/members/[id]/page";

const ROOT = path.resolve(__dirname, "..");
const PAGE_FILE = "src/app/(admin)/admin/members/[id]/page.tsx";
const FORM_FILE = "src/components/admin/issue-cert-form.tsx";
const pageSource = () => blankComments(readFileSync(path.join(ROOT, PAGE_FILE), "utf8"));
const formSource = () => blankComments(readFileSync(path.join(ROOT, FORM_FILE), "utf8"));

// ── The strings at issue ────────────────────────────────────────────────────

/** The surface key cert_schedules is read under. */
const CYCLE_SURFACE = "cert_schedules";
/** What staff call it (src/lib/admin-read-truth.ts). */
const CYCLE_LABEL = SURFACE_LABELS[CYCLE_SURFACE];
/** The repo's load-fault palette: amber. An absence is slate or red. */
const AMBER_FAULT = "border-amber-300 bg-amber-50";

/** A real PostgREST failure shape; its text must never reach a staff screen. */
const PG_MESSAGE = 'relation "public.cert_schedules" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select credential_type from cert_schedules",
  hint: null,
});
/** Postgres tells, every fragment unquoted on purpose. */
const DB_WORDS = /does not exist|Failing statement|42P01|42703|PGRST|public\./i;

// ── Cycle fixtures ──────────────────────────────────────────────────────────

/** Nobody could read the table. `{}` is a consequence, not a figure. */
const UNREADABLE: RenewalCycleRead = { months: {}, unreadable: [CYCLE_SURFACE] };
/** The table answered and holds no row at all — a real, publishable state. */
const READ_BUT_EMPTY: RenewalCycleRead = { months: {}, unreadable: [] };
/** The table answered: CAC renews on a 36-month cycle, CPRS is not published. */
const PUBLISHED: RenewalCycleRead = { months: { CAC: 36 }, unreadable: [] };

/** A fixed issue date, so nothing here depends on the clock. */
const ISSUED = "2026-12-12";
/** ISSUED + 36 months, and ISSUED + the 24-month default. */
const PLUS_36 = "2029-12-12";
const PLUS_24 = "2028-12-12";

// ── Page fixtures ───────────────────────────────────────────────────────────

type Resolve = (table: string, op: Op) => QueryResult;

const PROFILE_ROW = {
  id: MEMBER_ID,
  first_name: "Fixture",
  last_name: "Member",
  account_status: "approved",
  created_at: "2026-02-01T10:00:00Z",
};

const SCHEDULE_ROW = {
  credential_type: "CAC",
  renewal_cycle_months: 36,
  ceu_total_required: 41,
  ceu_ethics_required: 5,
  ceu_cultural_required: 7,
  ceu_clinical_supervision_required: 9,
  ceu_in_service_max: null,
  ceu_requirements_confirmed: true,
  grace_period_days: 0,
};

/** Profile answers; everything else is readable and EMPTY. */
const BASE: Resolve = (table) => (table === "profiles" ? { data: PROFILE_ROW } : {});

function client(resolve: Resolve): FakeClient {
  return makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    // Deliberately `given.data !== undefined`, never `given.data ?? []`: a
    // fixture answering `{ data: null }` IS the failed/zero-row shape, and
    // coalescing it to [] would make every failure test here test nothing.
    if (given.data !== undefined || given.error !== undefined || given.count !== undefined) {
      return given;
    }
    return { data: [] };
  });
}

type AdminPage = (props: { params: { id: string } }) => Promise<unknown>;

async function render(resolve: Resolve = BASE): Promise<unknown> {
  active = client(resolve);
  return (AdminMemberPage as unknown as AdminPage)({ params: { id: MEMBER_ID } });
}

/**
 * ASSERTED ON THE PROP, DELIBERATELY. `renewalCycle` reaches a client
 * component whose write gate calls a hook, so it can never be rendered in a
 * node environment and there is no printed text to pin. The element is found
 * by identity and its prop read — the honest form of this assertion, not an
 * accident of a walker that happens to see props.
 */
async function cycleProp(resolve: Resolve): Promise<RenewalCycleRead> {
  const hit = findElement(await render(resolve), IssueCertForm);
  expect(hit, "IssueCertForm is no longer on the member page").toBeTruthy();
  const cycle = hit!.props.renewalCycle as RenewalCycleRead | undefined;
  expect(cycle, "the member page no longer passes renewalCycle").toBeTruthy();
  return cycle!;
}

beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(" "));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 0. THE SHAPE. Without `unreadable` always present, nothing below can hold.
// ═══════════════════════════════════════════════════════════════════════════

describe("the cycle read's status travels with its figures", () => {
  it("tells a failed read from a table that answered with no rows", () => {
    // The whole defect in two lines: both have `months: {}`.
    expect(UNREADABLE.months).toEqual(READ_BUT_EMPTY.months);
    expect(renewalCycleUnreadable(UNREADABLE)).toBe(true);
    expect(renewalCycleUnreadable(READ_BUT_EMPTY)).toBe(false);
  });

  it("does not call a published cycle unreadable", () => {
    expect(renewalCycleUnreadable(PUBLISHED)).toBe(false);
  });

  it("ignores another surface's failure", () => {
    // One unreadable list serves the whole page; only this key is this form's.
    expect(renewalCycleUnreadable({ months: { CAC: 36 }, unreadable: ["certifications"] })).toBe(
      false,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE PREFILL, BOTH DIRECTIONS.
// ═══════════════════════════════════════════════════════════════════════════

describe("what the quick-issue shortcut puts in the expiration field", () => {
  it("prefills nothing, and says why, when the cycle could not be read", () => {
    const prefill = prefillExpiration(ISSUED, "CAC", UNREADABLE);
    expect(prefill.expirationDate).toBe("");
    expect(prefill.notice).toBe(RENEWAL_CYCLE_UNREADABLE_NOTE);
  });

  it("prefills the PUBLISHED cycle when the read answered", () => {
    // The over-firing twin: this prefill is the point of the shortcut.
    const prefill = prefillExpiration(ISSUED, "CAC", PUBLISHED);
    expect(prefill.expirationDate).toBe(PLUS_36);
    expect(prefill.notice).toBeNull();
  });

  it("still prefills the 24-month default when ABCAC has published no cycle", () => {
    // THE BLANKET-GUARD DETECTOR. A guard that refuses whenever no cycle is
    // FOUND — rather than only when the read did not answer — turns ABCAC's
    // own unpublished-cycle behaviour into a load-failure message, and this
    // is the assertion that fails for it.
    for (const cycle of [READ_BUT_EMPTY, PUBLISHED]) {
      const prefill = prefillExpiration(ISSUED, "CPRS", cycle);
      expect(prefill.expirationDate).toBe(PLUS_24);
      expect(prefill.notice).toBeNull();
    }
    expect(DEFAULT_RENEWAL_CYCLE_MONTHS).toBe(24);
  });

  it("matches a credential type the published row names, not another", () => {
    expect(prefillExpiration(ISSUED, "CAC", PUBLISHED).expirationDate).toBe(PLUS_36);
    expect(prefillExpiration(ISSUED, "CCS", PUBLISHED).expirationDate).toBe(PLUS_24);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE WRITE GATE, BOTH DIRECTIONS. A wrong date is worse than none.
// ═══════════════════════════════════════════════════════════════════════════

describe("whether the issue may be written", () => {
  it("refuses the shortcut's write while the cycle is unreadable and no date is set", () => {
    expect(
      issueBlockedReason({ fromShortcut: true, expirationDate: "", cycle: UNREADABLE }),
    ).toBe(EXPIRATION_NOT_COMPUTED_NOTE);
  });

  it("lets it through once a staff member has typed a date themselves", () => {
    // Not a guess any more: a human supplied it. Whitespace is not a date.
    expect(
      issueBlockedReason({ fromShortcut: true, expirationDate: PLUS_24, cycle: UNREADABLE }),
    ).toBeNull();
    expect(
      issueBlockedReason({ fromShortcut: true, expirationDate: "   ", cycle: UNREADABLE }),
    ).toBe(EXPIRATION_NOT_COMPUTED_NOTE);
  });

  it("does not block the ordinary case, with or without a date", () => {
    // Both halves of "do not block issuing a certificate in the ordinary
    // case": a readable cycle never blocks, and the manual path — where this
    // form never computed a date in the first place — is not gated at all.
    for (const cycle of [PUBLISHED, READ_BUT_EMPTY]) {
      for (const expirationDate of ["", PLUS_24]) {
        expect(issueBlockedReason({ fromShortcut: true, expirationDate, cycle })).toBeNull();
      }
    }
    for (const expirationDate of ["", PLUS_24]) {
      expect(
        issueBlockedReason({ fromShortcut: false, expirationDate, cycle: UNREADABLE }),
      ).toBeNull();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE COPY. Staff may read more than a member; never Postgres.
// ═══════════════════════════════════════════════════════════════════════════

describe("what the refusals say", () => {
  const NOTES = [
    { name: "the prefill notice", text: RENEWAL_CYCLE_UNREADABLE_NOTE },
    { name: "the write refusal", text: EXPIRATION_NOT_COMPUTED_NOTE },
  ] as const;

  it("names the surface that failed, in the words staff use for it", () => {
    expect(CYCLE_LABEL, "cert_schedules lost its staff label").toBeTruthy();
    for (const note of NOTES) expect(note.text, note.name).toContain(CYCLE_LABEL);
  });

  it("carries no constraint name, no SQL and no PostgREST code", () => {
    for (const note of NOTES) {
      expect(note.text, note.name).not.toMatch(DB_WORDS);
      expect(note.text, note.name).not.toMatch(/select |cert_schedules|_check|relation/i);
    }
  });

  it("tells the reader what to do next", () => {
    for (const note of NOTES) expect(note.text, note.name).toMatch(/Reload|type the/);
  });

  it("does not turn an unpublished cycle into a load failure", () => {
    // The prefill notice must say what it is NOT, or a reader concludes ABCAC
    // never published a cycle for this credential.
    expect(RENEWAL_CYCLE_UNREADABLE_NOTE).toContain(
      "not a statement that ABCAC has published no renewal cycle",
    );
  });

  it("says why the date matters, so nobody shrugs and types one", () => {
    expect(RENEWAL_CYCLE_UNREADABLE_NOTE).toMatch(/renewal reminders/);
    expect(EXPIRATION_NOT_COMPUTED_NOTE).toMatch(/cannot work the date out/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE PAGE. What it hands the form, both directions.
// ═══════════════════════════════════════════════════════════════════════════

describe("what /admin/members/[id] hands the Issue form", () => {
  const schedulesFailing: Resolve = (t) =>
    t === "profiles" ? { data: PROFILE_ROW } : t === "cert_schedules" ? { error: dbError() } : {};
  const schedulesPublished: Resolve = (t) =>
    t === "profiles"
      ? { data: PROFILE_ROW }
      : t === "cert_schedules"
        ? { data: [SCHEDULE_ROW] }
        : {};

  it("names cert_schedules as unreadable when that read failed", async () => {
    const cycle = await cycleProp(schedulesFailing);
    expect(cycle.unreadable).toContain(CYCLE_SURFACE);
    expect(cycle.months).toEqual({});
    // And the form, handed that, prefills nothing — the two halves joined.
    expect(prefillExpiration(ISSUED, "CAC", cycle).expirationDate).toBe("");
  });

  it("reports every read as answered when they did, with the published figures", async () => {
    const cycle = await cycleProp(schedulesPublished);
    expect(cycle.unreadable).toEqual([]);
    expect(cycle.months).toEqual({ CAC: 36 });
    expect(prefillExpiration(ISSUED, "CAC", cycle).expirationDate).toBe(PLUS_36);
  });

  it("reports an answered-but-empty table as answered, not as a failure", async () => {
    // The direction a blanket fix breaks: no rows published is not a fault.
    const cycle = await cycleProp(BASE);
    expect(cycle.unreadable).toEqual([]);
    expect(cycle.months).toEqual({});
    expect(prefillExpiration(ISSUED, "CAC", cycle).expirationDate).toBe(PLUS_24);
    expect(prefillExpiration(ISSUED, "CAC", cycle).notice).toBeNull();
  });

  it("does not report cert_schedules unreadable when a DIFFERENT read failed", async () => {
    const certsFailing: Resolve = (t) =>
      t === "profiles" ? { data: PROFILE_ROW } : t === "certifications" ? { error: dbError() } : {};
    expect((await cycleProp(certsFailing)).unreadable).not.toContain(CYCLE_SURFACE);
  });

  it("logs the real reason and puts none of it on the screen", async () => {
    const tree = await render(schedulesFailing);
    expect(logged.join(" "), "the failure was never logged").toMatch(/does not exist/);
    expect(logged.join(" ")).toContain(`${CYCLE_SURFACE}`);
    // The lenient walk sees props too, so it is the harder way to pass this.
    expect(await deepCollapsedAsync(tree)).not.toMatch(DB_WORDS);
  });

  it("still renders the rest of the record, so one read does not blank the page", async () => {
    // A cycle that could not be read must not become a refusal to issue
    // anything: the section and its form are still there.
    expect(await deepCollapsedStrictAsync(await render(schedulesFailing))).toContain(
      "Issue a certification to this member",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE SOURCE. The defect's exact shapes must not come back.
// ═══════════════════════════════════════════════════════════════════════════

describe("the source, with every comment blanked", () => {
  it("no longer takes a bare figure map with no status beside it", () => {
    const form = formSource();
    expect(form).not.toContain("scheduleMonths");
    expect(form).toContain("renewalCycle");
    // The status is a required field of the prop, not an optional sibling flag.
    expect(form).toMatch(/months: Record<string, number>;\s*unreadable: string\[\];/);
  });

  it("no longer reaches for a default cycle without consulting the read", () => {
    const form = formSource();
    // The old shape, exactly: `scheduleMonths[app.certType] ?? 24`.
    expect(form).not.toMatch(/\[app\.certType\]\s*\?\?\s*24/);
    // The 24 lives in one named place now, behind the unreadable check.
    expect(form).toContain("DEFAULT_RENEWAL_CYCLE_MONTHS = 24");
    expect(form).toMatch(/renewalCycleUnreadable\(cycle\)/);
  });


  it("gates the insert, not just the prefill", () => {
    const form = formSource();
    const insertAt = form.indexOf('.from("certifications")');
    const gateAt = form.indexOf("issueBlockedReason({");
    expect(insertAt, "the form no longer inserts the certification").toBeGreaterThan(-1);
    expect(gateAt, "the write gate is gone").toBeGreaterThan(-1);
    // The gate returns before the insert can run.
    expect(gateAt).toBeLessThan(insertAt);
  });

  /**
   * THE EARLY RETURN ITSELF, because nothing else can reach it. `onSubmit`
   * lives in a client component whose write gate calls a hook, so it cannot be
   * invoked in this environment, and a gate whose reason is computed and then
   * ignored — `if (blocked && false)` — passes every behavioural assertion
   * above while writing the credential anyway. So the statement is pinned, on
   * the comment-blanked source with its whitespace collapsed.
   */
  const normalizedForm = () => formSource().replace(/\s+/g, " ");

  it("returns on the gate's reason rather than computing and ignoring it", () => {
    expect(normalizedForm()).toContain(
      "if (blocked) { setMsg(blocked); setIsError(true); return; }",
    );
  });

  it("asks the gate about the shortcut that is actually in use", () => {
    // A gate fed a constant could never fire. `sourceApplicationId` is set
    // only by quickIssue, which is the path that was supposed to supply a date.
    expect(normalizedForm()).toContain("fromShortcut: sourceApplicationId !== null");
    expect(normalizedForm()).toContain("cycle: renewalCycle");
  });

  it("renders the fault in the repo's load-fault palette", () => {
    expect(formSource()).toContain(AMBER_FAULT);
  });

  it("renders no date through toLocaleDateString", () => {
    expect(formSource()).not.toContain("toLocaleDateString");
    expect(pageSource()).not.toContain("toLocaleDateString");
  });

  it("builds the form's cycle from the bound read, not from the rows alone", () => {
    const page = pageSource();
    expect(page).toMatch(/unreadable:\s*schedulesRead\.unreadable/);
    expect(page).toContain("renewalCycle={renewalCycle}");
    expect(page).not.toContain("scheduleMonths={scheduleMonths}");
    // And that read is still the bound one, under the key the form looks for.
    expect(page).toMatch(/"cert_schedules",\s*READ_CONTEXT,/);
  });
});
