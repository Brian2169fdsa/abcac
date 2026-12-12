// ABCAC — a failed read is never shown to a member as "you have nothing".
//
// ── The class of defect ─────────────────────────────────────────────────────
// supabase-js RESOLVES a failed query. It returns `{ data: null, error }` and
// throws nothing, so `const { data } = await supabase.from(...)` is a complete,
// silent swallow: the page carries on with an empty list and renders its empty
// state. "ABCAC holds nothing for you" and "ABCAC could not be asked" then look
// identical to the member, and the empty one is the sentence that gets acted
// on. PR #199 closed this on /account/renewals, where a failed certifications
// read told a CAC holder they did not hold an ABCAC credential. The same shape
// was live on a dozen more surfaces, and three of them cost money:
//
//   * /account/applications marked a paid fee "Not recorded" and re-offered
//     the pay buttons;
//   * /account/forms showed "Final step: pay your fee" on a submitted packet;
//   * /account/testing hid an exam pre-registration already in flight, leaving
//     only a NEW $225-$275 registration on the page.
//
// And /api/account/export discarded all seven of its errors, so a failed read
// became `"certifications": []` inside the one file a member forwards to an
// employer or to another certification board, with nothing to say so.
//
// ── What this file proves ──────────────────────────────────────────────────
//   1. For every fixed surface: a failing query prints the "could not load"
//      sentence and NOT the empty-state sentence, and a genuinely empty result
//      prints the empty-state sentence and NOT the failure sentence. Those two
//      cases being distinguishable is the whole point.
//   2. No Postgres text reaches the rendered tree or a response body.
//   3. The export refuses rather than producing a file with a hole in it.
//   4. An ENUMERATION over src/app/(portal) and src/app/api/account, so a NEW
//      unguarded read fails this test instead of waiting to be noticed.
//   5. The $500/yr CEU-provider subscription is no longer offered to everyone.
//
// There is no jsdom and no react-testing-library here (project rule): each page
// is an async server component, so it is invoked as the plain function it is
// and the element tree it RETURNS is walked for the strings it would print —
// the same harness as tests/member-payment-provenance.test.ts.
//
// Every id, name and row below is synthetic. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import * as React from "react";

// The portal pages are compiled with the classic JSX runtime and carry no
// `import React`, so the factory resolves against the global at call time.
(globalThis as unknown as { React: typeof React }).React = React;

import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";
import { deepPrintedStrings } from "./helpers/element-walk";
import {
  collapse,
  resolveSourceAllowlist,
  type SourceOccurrence,
} from "./helpers/source-occurrence-allowlist";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** The signed-in member for every page test. Synthetic; no real member id. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000002";

let active: FakeClient & { client: { storage?: unknown } };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import { MEMBER_LOAD_ERROR, MEMBER_READ_ERROR, describeError } from "@/lib/member-safe-error";
import {
  isPortalProductVisible,
  productRequiresProviderEndorsement,
  CEU_PROVIDER_FEE_SLUG,
} from "@/lib/portal-routing";

import AccountDashboardPage from "@/app/(portal)/account/page";
import AccountCertificationsPage from "@/app/(portal)/account/certifications/page";
import AccountInvoicesPage from "@/app/(portal)/account/invoices/page";
import AccountApplicationsPage from "@/app/(portal)/account/applications/page";
import AccountRequestsPage from "@/app/(portal)/account/requests/page";
import AccountTestingPage from "@/app/(portal)/account/testing/page";
import AccountTestingCheckoutPage from "@/app/(portal)/account/testing/checkout/page";
import AccountCertificationSyncPage from "@/app/(portal)/account/certification-sync/page";
import AccountSettingsPage from "@/app/(portal)/account/settings/page";
import AccountProfilePage from "@/app/(portal)/account/profile/page";
import AccountExperiencePage from "@/app/(portal)/account/experience/page";
import AccountNotificationsPage from "@/app/(portal)/account/notifications/page";
import AccountOnboardingPage from "@/app/(portal)/account/onboarding/page";
import { GET as exportGET } from "@/app/api/account/export/route";
import { EXPORT_UNAVAILABLE_CODE, EXPORT_UNAVAILABLE_MESSAGE } from "@/lib/account-export";

// ── The sentinel ───────────────────────────────────────────────────────────
// A real PostgREST failure shape. Its `message` is the string that must never
// reach a member, and it is distinctive enough that finding it anywhere in a
// rendered tree or a response body can only mean a leak.
const PG_MESSAGE = 'relation "certifications" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select * from certifications",
  hint: null,
});

/** Words only a database writes. */
const DB_WORDS = /relation "|does not exist|constraint|PGRST|42P01|Failing statement/i;

// ── Harness ────────────────────────────────────────────────────────────────

// The walk is the shared deep one (tests/helpers/element-walk.ts): a child
// component in the tree is RENDERED rather than read through its props, so a
// leak one component below the page is part of what this page is asserted to say.

/**
 * A client where every table reads EMPTY and nothing fails, unless `resolve`
 * says otherwise. `storage` is stubbed because /account/certifications signs
 * its certificate documents.
 */
function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): typeof active {
  const fake = makeClient({ id: MEMBER_ID }, (table, op) => {
    const given = resolve(table, op);
    if (given.data !== undefined || given.error !== undefined) return given;
    return { data: [] };
  });
  (fake.client as { storage?: unknown }).storage = {
    from: () => ({
      createSignedUrl: () =>
        Promise.resolve({ data: { signedUrl: "https://example.invalid/signed" }, error: null }),
    }),
  };
  return fake as typeof active;
}

/** Every table empty; the named one fails with the Postgres sentinel. */
const failing = (table: string) => client((t) => (t === table ? { error: dbError() } : {}));

type MemberPage = (props: never) => Promise<unknown>;

async function printedBy(page: MemberPage, c: typeof active, props: unknown = {}): Promise<string> {
  active = c;
  return deepPrintedStrings(await page(props as never)).join("\u0000");
}

// ── The surfaces, and the two sentences that must never be confused ────────

interface Surface {
  label: string;
  page: MemberPage;
  props?: unknown;
  /** The table whose failure this surface must report. */
  table: string;
  /** Printed when the read FAILED. */
  failure: string;
  /**
   * The sentence this surface prints when the member genuinely has none — the
   * one a failed read used to be mistaken for. Absent on the surfaces whose
   * empty state is not a sentence but a BLANK FORM or a MISSING PANEL
   * (/account/profile, /account/settings, /account/onboarding,
   * /account/testing, /account/certification-sync): there is no "you have
   * none" claim to confuse, and the fix there is that the page says the fields
   * it is showing are not the member's saved values.
   */
  empty?: string;
  /** Something the surface always prints — proof the walk read it at all. */
  marker: string;
  /**
   * The SHARED sentence this surface masks its failure with — the one word of
   * the banner that is not written per page.
   *
   * It is per-surface and not a constant of this file because the whole point
   * of #282 is that it differs: MEMBER_LOAD_ERROR is the packet's sentence
   * ("nothing you have saved has been lost. Do not start over.") and belongs
   * only to /account/forms, which is not among the surfaces here. Every one of
   * these pages used to print it anyway, so a member whose certification list
   * failed to load was told about a packet they were not filling in. Asserted
   * in BOTH directions below: present when the read failed, absent when it
   * answered and found nothing.
   *
   * `null` for the one surface that masks nothing shared — /account/testing/
   * checkout logs the detail and writes its own sentence. Stated rather than
   * omitted, so a new surface cannot arrive without an answer to this.
   */
  mask: string | null;
}

const SURFACES: Surface[] = [
  {
    label: "/account (the dashboard)",
    page: AccountDashboardPage as MemberPage,
    table: "certifications",
    failure: "it is showing you no figures rather than zeros",
    empty: "No active certification",
    marker: "Welcome,",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/certifications (certificate & wallet card)",
    page: AccountCertificationsPage as MemberPage,
    table: "certifications",
    failure: "This is not a statement that ABCAC has issued you none",
    empty: "No certifications issued yet.",
    marker: "Certificate & Wallet Card",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/invoices",
    page: AccountInvoicesPage as MemberPage,
    props: { searchParams: {} },
    table: "invoices",
    failure: "Your invoices could not be loaded just now",
    empty: "No invoices yet.",
    marker: "Invoices & Receipts",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/applications",
    page: AccountApplicationsPage as MemberPage,
    table: "applications",
    failure: "Your applications could not be loaded just now",
    empty: "submitted an application yet",
    marker: "Application Status",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/requests",
    page: AccountRequestsPage as MemberPage,
    table: "reciprocity_requests",
    failure: "Your reciprocity transfers could not be loaded just now",
    empty: "No reciprocity transfers started yet.",
    marker: "IC&RC reciprocity transfer",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/testing (exam pre-registration)",
    page: AccountTestingPage as MemberPage,
    props: { searchParams: {} },
    table: "testing_requests",
    failure: "refresh in a moment rather than registering again",
    marker: "New pre-registration request",
    mask: MEMBER_READ_ERROR,
  },
  {
    // The resume-payment page. Its failure mode was not an empty state but a
    // BARE REDIRECT onto /account/testing, which offers a new registration — so
    // a dropped read error sent the member round to paying a second exam fee
    // with nothing on screen to explain the trip.
    label: "/account/testing/checkout (resume payment)",
    page: AccountTestingCheckoutPage as MemberPage,
    props: { searchParams: { id: "00000000-0000-4000-8000-0000000000aa" } },
    table: "testing_requests",
    failure: "do not register again",
    marker: "Back to Exam Registration",
    mask: null,
  },
  {
    label: "/account/certification-sync",
    page: AccountCertificationSyncPage as MemberPage,
    props: { searchParams: {} },
    table: "certifications",
    failure: "rather than filing a second",
    marker: "Certification Sync Request",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/settings",
    page: AccountSettingsPage as MemberPage,
    table: "notification_preferences",
    failure: "not your saved",
    marker: "Account Settings",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/profile",
    page: AccountProfilePage as MemberPage,
    table: "profiles",
    failure: "because your details could not be read",
    marker: "Profile & Settings",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/experience",
    page: AccountExperiencePage as MemberPage,
    table: "employment_records",
    failure: "Your employment records could not be loaded just now",
    empty: "No employment records yet.",
    marker: "Experience & Credentials",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/notifications",
    page: AccountNotificationsPage as MemberPage,
    props: { searchParams: {} },
    table: "notifications",
    failure: "Your notifications could not be loaded just now",
    empty: "No notifications yet.",
    marker: "Notifications",
    mask: MEMBER_READ_ERROR,
  },
  {
    label: "/account/onboarding",
    page: AccountOnboardingPage as MemberPage,
    table: "profiles",
    failure: "because your registration could not be read",
    marker: "Complete your registration",
    mask: MEMBER_READ_ERROR,
  },
];

beforeEach(() => {
  active = client();
  // logAndMask writes the real detail to the server log. That is the point of
  // it; silence the noise so a failing assertion is readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

// ═══════════════════════════════════════════════════════════════════════════
// 0. THE HARNESS IS REAL — run first, so no `not.toContain` below can pass
//    because the walk reads nothing at all.
// ═══════════════════════════════════════════════════════════════════════════

describe("the harness can see what a page prints, including a leak", () => {
  it("the walk finds a Postgres sentence when one IS in the tree", () => {
    // The positive control for every `not.toContain(PG_MESSAGE)` below: if a
    // page did render the provider text, this walk would find it.
    const leaky = React.createElement("div", null, `Error: ${PG_MESSAGE}`);
    expect(deepPrintedStrings(leaky).join("\u0000")).toContain(PG_MESSAGE);
    expect(DB_WORDS.test(PG_MESSAGE)).toBe(true);
  });

  it("the sentinel really is the kind of text logAndMask exists to hide", () => {
    expect(describeError(dbError())).toContain(PG_MESSAGE);
    expect(describeError(dbError())).toContain("code=42P01");
  });

  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s renders text at all — the walk reads its own copy",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, client(), surface.props ?? {});
      expect(printed.length).toBeGreaterThan(50);
      expect(printed).toContain(surface.marker);
    },
  );

  it("the surfaces that HAVE a 'you have none' sentence are the ones at risk", () => {
    // The confusion PR #199 named only exists where the page prints a claim
    // about the member. Five surfaces print a blank form instead; they are
    // covered by the failure-sentence assertions, not by this list.
    const withEmptyState = SURFACES.filter((s) => s.empty).map((s) => s.label);
    expect(withEmptyState).toHaveLength(7);
  });

  it("the fake client really does hand a page an error", async () => {
    const c = failing("certifications");
    active = c;
    const { error } = await c.client.from("certifications").select("*");
    expect(error).toMatchObject({ message: PG_MESSAGE });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. "could not load" and "you have none" are never the same sentence.
// ═══════════════════════════════════════════════════════════════════════════

describe("a failed read is distinguishable from an empty account", () => {
  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s says the read failed",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).toContain(surface.failure);
      // And it still renders — a load failure is not a crash.
      expect(printed).toContain(surface.marker);
    },
  );

  it.each(SURFACES.filter((s) => s.mask).map((s) => [s.label, s] as const))(
    "%s masks it with the sentence that is TRUE of this page, not the packet's",
    async (_label, surface) => {
      // The positive half of #282. `surface.failure` above is the page's own
      // sentence and was already right; what was wrong was the shared sentence
      // in front of it, which told a member reading a list of credentials or
      // invoices that their SAVED PACKET could not be loaded and not to start
      // over. Both halves are asserted, because a page that printed neither —
      // or that printed the packet one again — is the regression.
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).toContain(surface.mask as string);
      expect(printed).not.toContain(MEMBER_LOAD_ERROR);
      expect(printed).not.toContain("saved packet");
      expect(printed).not.toContain("Do not start over");
    },
  );

  it.each(SURFACES.filter((s) => s.empty).map((s) => [s.label, s] as const))(
    "%s does NOT print its 'you have none' sentence when the read failed",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).not.toContain(surface.empty as string);
    },
  );

  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s claims nothing failed when the member simply has none",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, client(), surface.props ?? {});
      if (surface.empty) expect(printed).toContain(surface.empty);
      expect(printed).not.toContain(surface.failure);
      // The negative half, against the sentence this page NOW shows. Asserting
      // only the packet one would pass for ever once the masks were swapped,
      // and would not notice a constant wired in unconditionally.
      if (surface.mask) expect(printed).not.toContain(surface.mask);
      expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. No Postgres text ever reaches the member.
// ═══════════════════════════════════════════════════════════════════════════

describe("no raw database error reaches the rendered output", () => {
  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s prints no provider text when its read fails",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).not.toContain(PG_MESSAGE);
      expect(printed).not.toContain("42P01");
      expect(printed).not.toContain("Failing statement");
    },
  );

  it("every surface logs the real detail server-side instead", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    for (const surface of SURFACES) {
      await printedBy(surface.page, failing(surface.table), surface.props ?? {});
    }
    // Staff and these tests can still see exactly what Postgres rejected.
    expect(logged.join("\n")).toContain(PG_MESSAGE);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2b. THE THREE READS THAT COST MONEY.
//
// A fee state read as "not paid" because it could not be READ is the one
// silent failure that charges the member twice.
// ═══════════════════════════════════════════════════════════════════════════

describe("a fee is never reported unpaid because the payment read failed", () => {
  it("/account/applications says \"Could not check\", not \"Not recorded\"", async () => {
    const paidSubmission = {
      linked_record_id: "app-fixture",
      status: "paid",
    };
    const application = {
      id: "app-fixture",
      app_type: "initial",
      cert_type: "CAC",
      status: "submitted",
      submitted_at: "2026-03-01T00:00:00Z",
      reviewed_at: null,
      est_completion: null,
      admin_notes: null,
    };

    // Baseline: the read works and the fee reads "Paid".
    const ok = await printedBy(
      AccountApplicationsPage as MemberPage,
      client((t) => {
        if (t === "applications") return { data: [application] };
        if (t === "payment_submissions") return { data: [paidSubmission] };
        return { data: [] };
      }),
    );
    expect(ok).toContain("Paid");
    expect(ok).not.toContain("Could not check");

    // The payment read fails: the page must NOT say the fee is not recorded,
    // and must not offer the pay buttons again.
    const broken = await printedBy(
      AccountApplicationsPage as MemberPage,
      client((t) => {
        if (t === "applications") return { data: [application] };
        if (t === "payment_submissions") return { error: dbError() };
        return { data: [] };
      }),
    );
    expect(broken).toContain("Could not check");
    expect(broken).not.toContain("Not recorded");
    expect(broken).not.toContain("Complete the payment linked to this application");
  });

  it("/account/forms hands the workspace feeStateUnknown instead of feePaid=false", async () => {
    const FormsPage = (await import("@/app/(portal)/account/forms/page")).default as MemberPage;
    /** The props of the element that drives the "Final step: pay your fee" panel. */
    const workspaceProps = async (c: typeof active) => {
      active = c;
      const tree = await FormsPage({ searchParams: { workflow: "initial:cac" } } as never);
      let found: Record<string, unknown> | null = null;
      const walk = (node: unknown, depth = 0) => {
        if (found || depth > 40 || node == null || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const child of node) walk(child, depth + 1);
          return;
        }
        const element = node as { props?: Record<string, unknown> };
        if (element.props && "feeStateUnknown" in element.props) {
          found = element.props;
          return;
        }
        if (element.props) for (const value of Object.values(element.props)) walk(value, depth + 1);
      };
      walk(tree);
      return found as Record<string, unknown> | null;
    };

    // member_notes must hold a digital packet for the page to open this row
    // (packetCandidates / parsePacketDetails). Synthetic, no member data.
    const application = {
      id: "app-fixture",
      status: "submitted",
      member_notes: JSON.stringify({ requestKind: "digital_application_packet", submissionMode: "digital", documents: [] }),
      submitted_at: "2026-03-01T00:00:00Z",
    };
    const paid = await workspaceProps(
      client((t) => {
        if (t === "applications") return { data: [application] };
        if (t === "payment_submissions") return { data: [{ id: "sub-fixture" }] };
        return { data: [] };
      }),
    );
    expect(paid).not.toBeNull();
    expect(paid?.feePaid).toBe(true);
    expect(paid?.feeStateUnknown).toBe(false);

    const unreadable = await workspaceProps(
      client((t) => {
        if (t === "applications") return { data: [application] };
        if (t === "payment_submissions") return { error: dbError() };
        return { data: [] };
      }),
    );
    expect(unreadable?.feePaid).toBe(false);
    expect(unreadable?.feeStateUnknown).toBe(true);
  });

  it("the workspace suppresses the pay prompt on an unknown fee state", () => {
    const source = read("src/components/digital-application-workspace.tsx");
    // `awaitingFee` is what renders "Final step: pay your fee".
    expect(source).toContain("!feePaid && !feeStateUnknown");
    expect(source).toContain("const feeUnreadable = locked && !decided && feeStateUnknown;");
    expect(source).toContain("We could not check whether your fee has been recorded.");
  });

  it("/account/testing never hides an in-flight exam request without saying so", async () => {
    // The third money case: a hidden pre-registration leaves only a NEW
    // $225-$275 registration on the page.
    const printed = await printedBy(
      AccountTestingPage as MemberPage,
      failing("testing_requests"),
      { searchParams: {} },
    );
    expect(printed).toContain("refresh in a moment rather than registering again");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2b-ii. /account/experience reads THREE tables, and each one speaks only for
//        itself.
//
// Two defects of this same class lived here after the first fix. One `loadError`
// flag covered both tables in the Promise.all, so a failed SUPERVISION read
// also told a member with no employment history that their employment records
// could not be loaded — a refusal to say a true thing, which sends somebody to
// ABCAC about a table that answered perfectly well. And the third read, the
// supervision recorded FOR the member, consulted its error (`if (!error)`) and
// then dropped it: no log line, no sentence, and the whole "Supervision You
// Receive" section vanished, because it renders only when the list is
// non-empty. A supervised member saw no sign the record exists.
//
// The page reads `supervision_records` TWICE — the supervisee direction first,
// then the supervisor direction inside the Promise.all — and the fake resolves
// per (table, op), so the two are separated by call order here exactly as the
// admin suite separates the two `profiles` reads. If that order ever changes
// these tests fail rather than quietly measure the other read.
// ═══════════════════════════════════════════════════════════════════════════

describe("/account/experience — three reads, three separate claims", () => {
  const EMPLOYMENT_FAILED = "Your employment records could not be loaded just now";
  const EMPLOYMENT_EMPTY = "No employment records yet.";
  const SUPERVISION_FAILED = "Your supervision records could not be loaded just now";
  const SUPERVISION_EMPTY = "No supervision records yet.";
  const SUPERVISEE_FAILED =
    "The supervision an ABCAC supervisor has recorded for you could not be loaded just now";
  const SUPERVISEE_SECTION = "Supervision You Receive";
  const AMBER_FAULT = "border-amber-300 bg-amber-50";

  const SUPERVISEE_ROW = {
    id: "sup-fixture",
    supervisee_name: null,
    supervisee_credential: "CAC",
    start_date: "2026-01-01",
    end_date: null,
    status: "active",
    supervisor: { first_name: "Fixture", last_name: "Supervisor", email: null },
  };

  /** The two `supervision_records` reads, in the page's declaration order. */
  const supervisionReads = (supervisee: QueryResult, supervisor: QueryResult = { data: [] }) => {
    let seen = 0;
    return client((t) => {
      if (t !== "supervision_records") return {};
      seen += 1;
      return seen === 1 ? supervisee : supervisor;
    });
  };

  const experience = (c: typeof active) => printedBy(AccountExperiencePage as MemberPage, c);

  it("blames only the employment table when only the employment read failed", async () => {
    const printed = await experience(failing("employment_records"));
    expect(printed).toContain(EMPLOYMENT_FAILED);
    expect(printed).not.toContain(EMPLOYMENT_EMPTY);
    // The over-firing twin, in the same render: the supervision read answered
    // and found nothing, and that is a true thing this page must still say.
    expect(printed).toContain(SUPERVISION_EMPTY);
    expect(printed).not.toContain(SUPERVISION_FAILED);
  });

  it("blames only the supervision table when only the supervision read failed", async () => {
    const printed = await experience(supervisionReads({ data: [] }, { error: dbError() }));
    expect(printed).toContain(SUPERVISION_FAILED);
    expect(printed).not.toContain(SUPERVISION_EMPTY);
    // The other half of the same over-fire: employment answered, and empty.
    expect(printed).toContain(EMPLOYMENT_EMPTY);
    expect(printed).not.toContain(EMPLOYMENT_FAILED);
  });

  it("says the supervision recorded FOR the member could not be read", async () => {
    const printed = await experience(supervisionReads({ error: dbError() }));
    // The section is SHOWN, which it was not before: hidden is what a member
    // who is supervised cannot tell from having no record.
    expect(printed).toContain(SUPERVISEE_SECTION);
    expect(printed).toContain(SUPERVISEE_FAILED);
    expect(printed).toContain(AMBER_FAULT);
    // And it does not claim anything about their record either way.
    expect(printed).not.toContain("You are not currently recorded as a supervisee.");
    // Nor does it blame the two tables that answered.
    expect(printed).not.toContain(EMPLOYMENT_FAILED);
    expect(printed).not.toContain(SUPERVISION_FAILED);
  });

  it("logs that third read's real reason, which it used to swallow in silence", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    await experience(supervisionReads({ error: dbError() }));
    expect(logged.join("\n")).toContain("supervision_records:supervisee");
    expect(logged.join("\n")).toContain(PG_MESSAGE);
  });

  it("says none of it when all three reads answered and found nothing", async () => {
    // The over-firing twin for the whole page. Note the supervisee SECTION is
    // absent here and that is right: there is nothing to show and nothing to
    // report, so a member who is not supervised is not told about supervision.
    const printed = await experience(client());
    expect(printed).toContain(EMPLOYMENT_EMPTY);
    expect(printed).toContain(SUPERVISION_EMPTY);
    expect(printed).not.toContain(EMPLOYMENT_FAILED);
    expect(printed).not.toContain(SUPERVISION_FAILED);
    expect(printed).not.toContain(SUPERVISEE_FAILED);
    expect(printed).not.toContain(SUPERVISEE_SECTION);
    expect(printed).not.toContain(MEMBER_READ_ERROR);
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
    expect(printed).not.toContain(AMBER_FAULT);
  });

  it("masks all three with the page's own sentence and not the packet's", async () => {
    // The three reads are bound separately (#281) but share one top banner, and
    // all three masks were MEMBER_LOAD_ERROR — the packet sentence, on a page
    // with no packet. The supervisee card keeps its own named sentence, which
    // is more specific than the shared one and so is not replaced by it.
    for (const c of [
      failing("employment_records"),
      supervisionReads({ data: [] }, { error: dbError() }),
      supervisionReads({ error: dbError() }),
    ]) {
      const printed = await experience(c);
      expect(printed).toContain(MEMBER_READ_ERROR);
      expect(printed).not.toContain(MEMBER_LOAD_ERROR);
      expect(printed).not.toContain("saved packet");
    }
    expect(await experience(supervisionReads({ error: dbError() }))).toContain(SUPERVISEE_FAILED);
  });

  it("still lists the supervision recorded for a member who has some", async () => {
    // The over-firing twin for the third read: the rows are the point of the
    // section, and the fix must not replace them with a notice.
    const printed = await experience(supervisionReads({ data: [SUPERVISEE_ROW] }));
    expect(printed).toContain(SUPERVISEE_SECTION);
    expect(printed).toContain("Fixture Supervisor");
    expect(printed).not.toContain(SUPERVISEE_FAILED);
    expect(printed).not.toContain(AMBER_FAULT);
  });

  it("leaks no Postgres text whichever of the three failed", async () => {
    for (const c of [
      failing("employment_records"),
      supervisionReads({ data: [] }, { error: dbError() }),
      supervisionReads({ error: dbError() }),
    ]) {
      const printed = await experience(c);
      expect(printed).not.toContain(PG_MESSAGE);
      expect(printed).not.toMatch(DB_WORDS);
      // It still renders — a load failure is not a crash.
      expect(printed).toContain("Experience & Credentials");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2c. "ABCAC has not published the requirement" is never said about a failure.
// ═══════════════════════════════════════════════════════════════════════════

describe("a failed cert_schedules read is not blamed on ABCAC", () => {
  const active_cert = {
    id: "cert-fixture",
    member_id: MEMBER_ID,
    cert_type: "CAC",
    status: "active",
    expiration_date: "2027-06-30",
    sync_enabled: false,
  };

  it("the dashboard says the requirement could not be LOADED, not that it is unpublished", async () => {
    const printed = await printedBy(
      AccountDashboardPage as MemberPage,
      client((t) => {
        if (t === "certifications") return { data: [active_cert] };
        if (t === "cert_schedules") return { error: dbError() };
        return { data: [] };
      }),
    );
    expect(printed).toContain("could not load ABCAC");
    expect(printed).not.toContain("has not published the CEU requirement");
    expect(printed).not.toContain(PG_MESSAGE);
  });

  it("and still says so plainly when ABCAC genuinely has no row", async () => {
    const printed = await printedBy(
      AccountDashboardPage as MemberPage,
      client((t) => (t === "certifications" ? { data: [active_cert] } : { data: [] })),
    );
    expect(printed).toContain("has not published the CEU requirement");
    expect(printed).not.toContain("could not load ABCAC");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE EXPORT. A hole in the file is worse than no file.
// ═══════════════════════════════════════════════════════════════════════════

describe("GET /api/account/export refuses rather than exporting a hole", () => {
  const body = async (c: typeof active) => {
    active = c;
    const res = await exportGET();
    return { res, json: JSON.parse(await res.text()) as Record<string, unknown> };
  };

  it("a failed certifications read does NOT produce a 200 with certifications: []", async () => {
    const { res, json } = await body(failing("certifications"));
    expect(res.status).toBe(503);
    expect(json.certifications).toBeUndefined();
    expect(json.payments).toBeUndefined();
    expect(json.profile).toBeUndefined();
    expect(json.exported_at).toBeNull();
  });

  it("names the section that failed, in plain English, with no provider text", async () => {
    const { res, json } = await body(failing("invoices"));
    expect(json.error).toBe(EXPORT_UNAVAILABLE_CODE);
    expect(json.message).toBe(EXPORT_UNAVAILABLE_MESSAGE);
    expect(json.sections_unavailable).toEqual(["invoices"]);
    const text = JSON.stringify(json);
    expect(text).not.toContain(PG_MESSAGE);
    expect(text).not.toMatch(DB_WORDS);
    expect(String(json.message)).toMatch(/try the download again/i);
    // The browser control is a plain <a download>, so even a saved refusal must
    // not land on disk looking like the member's data.
    expect(res.headers.get("Content-Disposition")).toContain("UNAVAILABLE");
    expect(res.headers.get("Content-Disposition")).not.toMatch(/filename="abcac-my-data-\d/);
  });

  it("reports several failed sections at once", async () => {
    const { json } = await body(
      client((t) => (t === "documents" || t === "payments" ? { error: dbError() } : {})),
    );
    expect(json.sections_unavailable).toEqual(["documents", "payments"]);
  });

  it("every one of the seven sections is covered, not just the first", async () => {
    const sections = [
      "profiles",
      "certifications",
      "ceu_records",
      "documents",
      "applications",
      "payments",
      "invoices",
    ];
    for (const table of sections) {
      const { res } = await body(failing(table));
      expect(res.status, `${table} must refuse the export`).toBe(503);
    }
  });

  it("a clean read still exports, and still carries the #205 payment keys", async () => {
    const { res, json } = await body(
      client((t) => {
        if (t === "profiles") return { data: { id: MEMBER_ID } };
        if (t === "certifications") return { data: [{ id: "cert-fixture" }] };
        return { data: [] };
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain("abcac-my-data-");
    expect(json.certifications).toEqual([{ id: "cert-fixture" }]);
    // Present whether or not anything was held back (PR #205).
    expect(json.payments_excluded_count).toBe(0);
    expect(String(json.payments_excluded_note)).toContain("payments_excluded_count");
    expect(json.error).toBeUndefined();
  });

  it("an empty account still exports — empty is not a failure", async () => {
    const { res, json } = await body(client((t) => (t === "profiles" ? { data: null } : {})));
    expect(res.status).toBe(200);
    expect(json.certifications).toEqual([]);
    expect(json.profile).toBeNull();
    expect(json.exported_at).toBeTypeOf("string");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. ENUMERATION. A new unguarded read fails here, by itself.
// ═══════════════════════════════════════════════════════════════════════════

/** Every .ts/.tsx file under the member-facing roots. */
function memberFacingFiles(): string[] {
  const roots = [path.join("src", "app", "(portal)"), path.join("src", "app", "api", "account")];
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(ROOT, rel))) {
      const next = path.join(rel, entry);
      if (statSync(path.join(ROOT, next)).isDirectory()) walk(next);
      else if (next.endsWith(".ts") || next.endsWith(".tsx")) found.push(next);
    }
  };
  for (const root of roots) walk(root);
  return found.sort();
}

/**
 * Every `const <destructuring> = <something with await>` in a file, as
 * { line, binding, initializer }. Comments are blanked first so a commented-out
 * example cannot register, and the scan is bracket-balanced so an array
 * destructure off `Promise.all([...])` and a ternary (`= x ? await a : b`) are
 * both read. The initializer comes back because the allowlist below is keyed on
 * the statement's text rather than on its line number, and `{ data: x }` alone
 * repeats within a file where `= await admin.from("applications")...` does not.
 */
function awaitBindings(code: string): { line: number; binding: string; initializer: string }[] {
  const out: { line: number; binding: string; initializer: string }[] = [];
  const OPEN = "([{";
  const CLOSE = ")]}";
  for (let i = 0; i < code.length; i += 1) {
    if (!/\bconst$/.test(code.slice(Math.max(0, i - 5), i + 1))) continue;
    let j = i + 1;
    while (j < code.length && /\s/.test(code[j])) j += 1;
    if (!"{[".includes(code[j])) continue;
    // Balanced scan to the end of the binding pattern.
    let depth = 0;
    let end = -1;
    for (let k = j; k < code.length; k += 1) {
      if (OPEN.includes(code[k])) depth += 1;
      else if (CLOSE.includes(code[k])) {
        depth -= 1;
        if (depth === 0) {
          end = k;
          break;
        }
      }
    }
    if (end === -1) continue;
    const binding = code.slice(j, end + 1);
    // The initializer: from `=` to the statement's own `;` at depth 0.
    let k = end + 1;
    while (k < code.length && /\s/.test(code[k])) k += 1;
    if (code[k] !== "=") continue;
    depth = 0;
    let stop = code.length;
    for (let m = k; m < code.length; m += 1) {
      if (OPEN.includes(code[m])) depth += 1;
      else if (CLOSE.includes(code[m])) depth -= 1;
      else if (code[m] === ";" && depth <= 0) {
        stop = m;
        break;
      }
    }
    const initializer = code.slice(k, stop);
    if (/\bawait\b/.test(initializer)) {
      out.push({ line: code.slice(0, i).split("\n").length, binding, initializer });
    }
  }
  return out;
}

/** Each `{ ... }` group inside a binding pattern that captures `data`. */
function dataGroups(binding: string): string[] {
  return (binding.match(/\{[^{}]*\}/g) ?? []).filter((g) => /\bdata\b/.test(g));
}

/** One unguarded read: `text` is its whole statement, which is what pins it. */
interface UnguardedRead extends SourceOccurrence {
  /** The `{ data: x }` group that has no `error` beside it. */
  group: string;
}

/**
 * Every member-facing read that does not bind `error`, in scan order — the one
 * enumeration the sweep and the allowlist are both read against, so they cannot
 * disagree about what is live.
 */
function unguardedReads(): UnguardedRead[] {
  const out: UnguardedRead[] = [];
  for (const file of memberFacingFiles()) {
    const code = blankComments(read(file));
    const slashed = file.split(path.sep).join("/");
    for (const { line, binding, initializer } of awaitBindings(code)) {
      const statement = collapse(`const ${binding} ${initializer}`);
      for (const group of dataGroups(binding)) {
        if (/\berror\b/.test(group)) continue;
        out.push({ file: slashed, line, text: statement, group: collapse(group) });
      }
    }
  }
  return out;
}

/**
 * Reads whose `error` is deliberately NOT destructured, each with the reason.
 * Anything not on this list must bind `error` beside `data` — which is what
 * makes a newly added unguarded read fail this test rather than ship.
 *
 * Keyed `<repository-relative file> :: <the whole const statement>`, whitespace
 * collapsed, and `<file> #2 :: <statement>` for the second of two identical
 * statements in one file. It used to be keyed `<file>:<line>`, and a four-line
 * import addition moved the testing-registration-form read from :86 to :89,
 * which failed twice over — the read looked unguarded and unlisted, and the
 * entry looked stale — for an edit that touched neither. The statement text
 * pins one read just as tightly, moves and re-wraps with it, and goes stale
 * when the read itself is rewritten, which is exactly when the reason below has
 * to be read again. The resolver, and the proof that an identical twin is not
 * waved through, are in tests/helpers/source-occurrence-allowlist.ts and
 * tests/admin-action-token-copy.test.ts.
 */
const ALLOWED_UNGUARDED: Record<string, string> = {
  // The two certification-sync save reads that used to sit here are gone: both
  // now bind `error`. Their reasons conceded the defect — "the refusal names
  // the member's selection rather than the read, so the cause is wrong" and "a
  // failed read is indistinguishable from a missing row" — which is a wrong
  // sentence told to a member confidently, not an exemption. The certifications
  // read answers a failure with "we could not check your certifications" and
  // the lookup with "we could not open your saved ... request", neither of
  // which asserts anything about the selection or the record; "select at least
  // two" and "request not found" are still returned where they are true. See
  // tests/cert-sync-refusal-cause.test.ts.
  "src/app/(portal)/account/testing/testing-registration-form.tsx :: const { data: auth } = await supabase.auth.getUser()":
    "client component reading its own auth user before checkout; a failed read yields no user and the next line throws MemberMessageError(\"Your session expired...\"), which the form shows inline — it cannot read as an empty state.",
  // The three /account/forms reads that used to sit here are gone: all three
  // now bind `error`. Their reasons conceded what was wrong with them — each
  // one "refuses in a sentence", but the sentence was about the MEMBER. A
  // failed read told an applicant whose exam pre-registration is sitting there
  // to "Select one of your own exam pre-registrations" (after refusing a save
  // carrying a whole packet of typing), and told an applicant whose packet is
  // saved to "Save the application before inviting a signer" / "Save your
  // packet before we read your upload into it" — a loop they cannot leave,
  // whose one available move is to start the packet again. A refusal naming
  // the wrong cause is a false statement said confidently, not an exemption.
  // Each now answers a read failure with "we could not open/check ... just
  // now", and the three member-caused sentences are still returned where they
  // are true. See tests/forms-save-return-truth.test.ts.
  //
  // The two signer-invitation reads that used to sit here (revoke and resend)
  // bind `error` the same way — see src/lib/signer-invitation.ts.
};

/** Enumerated once: the resolver matches these objects, not copies of them. */
const UNGUARDED = unguardedReads();

const ALLOWED = resolveSourceAllowlist(UNGUARDED, ALLOWED_UNGUARDED, {
  noun: "unguarded member-facing read",
  fix: "Either the read now binds `error` and the entry should go, or it does not and the "
    + "entry's reason has to be checked against the statement as it now reads before it is "
    + "re-keyed to it. Do not re-key an entry without reading what it now exempts.",
});

describe("every member-facing read handles its own error", () => {
  const files = memberFacingFiles();

  it("the enumeration actually found the member-facing files", () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files).toContain(path.join("src", "app", "api", "account", "export", "route.ts"));
    expect(files).toContain(path.join("src", "app", "(portal)", "account", "page.tsx"));
  });

  it("the scanner finds a `{ data }`-without-`error` destructure when one exists", () => {
    // Positive control: without this the sweep below could pass by finding
    // nothing at all.
    const sample = `
      const { data } = await supabase.from("x").select("*");
      const { data: a, error: e } = await supabase.from("y").select("*");
      const [{ data: b }, { data: c, error: f }] = await Promise.all([p, q]);
      const { data: d } = cond ? await supabase.from("z").select("*") : { data: null };
    `;
    const bindings = awaitBindings(sample);
    expect(bindings).toHaveLength(4);
    const unguarded = bindings.flatMap((b) => dataGroups(b.binding)).filter((g) => !/\berror\b/.test(g));
    // `{ data }`, `{ data: b }` and `{ data: d }` — the ternary included.
    expect(unguarded).toHaveLength(3);
  });

  it("no read in src/app/(portal) or src/app/api/account drops its error", () => {
    const offenders = UNGUARDED.filter((r) => !ALLOWED.isAllowed(r))
      .map((r) => `${r.file}:${r.line}  ${r.group}  in  ${r.text}${ALLOWED.noteFor(r)}`);
    expect(
      offenders,
      "a member-facing read must destructure `error` and say so on the page, "
        + "or be listed in ALLOWED_UNGUARDED with the reason it cannot mislead:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });

  it("the allowlist has no stale entries", () => {
    expect(
      ALLOWED.stale,
      "An entry no longer names an unguarded read. Moving the read down its file does "
        + "NOT do this, and nor does re-wrapping its query chain — the key is the "
        + "statement's text, not its line number — so one of these reads now binds "
        + "`error`, was deleted, or was rewritten into something its reason may no longer "
        + "describe.",
    ).toEqual([]);
    // One entry, one read: nothing is exempt by accident.
    expect(ALLOWED.resolvedCount).toBe(Object.keys(ALLOWED_UNGUARDED).length);
  });

  it("no allowlist entry is ambiguous or malformed", () => {
    // Two identical statements in one file is the one case a text key cannot
    // tell apart. An entry that does not say which one it means exempts
    // NEITHER and is reported here, so a second unguarded read that happens to
    // read exactly like an allowlisted one cannot slip through.
    expect(ALLOWED.ambiguous, "An allowlist entry does not pin one read.").toEqual([]);
    expect(
      ALLOWED.malformed,
      "An allowlist key is not `<file> :: <the const statement>` — a bare `<file>:<line>` "
        + "among them.",
    ).toEqual([]);
  });

  it("every allowlisted read carries a reason, not a shrug", () => {
    for (const [entry, reason] of Object.entries(ALLOWED_UNGUARDED)) {
      expect(reason.length, entry).toBeGreaterThan(80);
      // The reason has to say what the member gets instead of an empty state.
      expect(reason, entry).toMatch(/refus|throws|returns|explicit/i);
    }
  });

  it("every page that renders an empty state routes its failure through logAndMask", () => {
    for (const surface of SURFACES) {
      const file = SURFACE_SOURCES[surface.label];
      const source = read(file);
      expect(source, `${file} must import the member-safe helper`).toContain(
        '"@/lib/member-safe-error"',
      );
    }
  });
});

/** Which file each surface above lives in, for the source-level checks. */
const SURFACE_SOURCES: Record<string, string> = {
  "/account (the dashboard)": "src/app/(portal)/account/page.tsx",
  "/account/certifications (certificate & wallet card)":
    "src/app/(portal)/account/certifications/page.tsx",
  "/account/invoices": "src/app/(portal)/account/invoices/page.tsx",
  "/account/applications": "src/app/(portal)/account/applications/page.tsx",
  "/account/testing/checkout (resume payment)":
    "src/app/(portal)/account/testing/checkout/page.tsx",
  "/account/requests": "src/app/(portal)/account/requests/page.tsx",
  "/account/testing (exam pre-registration)": "src/app/(portal)/account/testing/page.tsx",
  "/account/certification-sync": "src/app/(portal)/account/certification-sync/page.tsx",
  "/account/settings": "src/app/(portal)/account/settings/page.tsx",
  "/account/profile": "src/app/(portal)/account/profile/page.tsx",
  "/account/experience": "src/app/(portal)/account/experience/page.tsx",
  "/account/notifications": "src/app/(portal)/account/notifications/page.tsx",
  "/account/onboarding": "src/app/(portal)/account/onboarding/page.tsx",
};

// ═══════════════════════════════════════════════════════════════════════════
// 5. The $500/yr CEU-provider subscription is not offered to every member.
// ═══════════════════════════════════════════════════════════════════════════

describe("the annual CEU-provider fee is not offered unsolicited", () => {
  const base = { highlightedSlug: "", validLinkedApplication: false, holdsCertification: true };

  it("names the one provider-endorsement product", () => {
    expect(CEU_PROVIDER_FEE_SLUG).toBe("annual-credential-fee-approved-ceu-providers");
    expect(productRequiresProviderEndorsement(CEU_PROVIDER_FEE_SLUG)).toBe(true);
    expect(productRequiresProviderEndorsement("printed-certificate-copy")).toBe(false);
    expect(productRequiresProviderEndorsement("certification-sync")).toBe(false);
  });

  it("is absent from the generic Payments list, for a holder and a non-holder alike", () => {
    expect(isPortalProductVisible({ ...base, slug: CEU_PROVIDER_FEE_SLUG })).toBe(false);
    expect(
      isPortalProductVisible({ ...base, slug: CEU_PROVIDER_FEE_SLUG, holdsCertification: false }),
    ).toBe(false);
  });

  it("is still payable when asked for by name, so the public /ceu button works", () => {
    // Deliberate: the eligibility rule is an ABCAC decision and nothing in the
    // schema records who is an approved provider, so this does NOT pretend to
    // enforce one. It stops the fee being PUSHED at 288 members while leaving
    // the path an actual provider arrives on intact.
    expect(
      isPortalProductVisible({
        ...base,
        slug: CEU_PROVIDER_FEE_SLUG,
        highlightedSlug: CEU_PROVIDER_FEE_SLUG,
      }),
    ).toBe(true);
    expect(read("src/app/(site)/ceu/page.tsx")).toContain("/account/payments?product=${annual.slug}");
  });

  it("the Payments page tells a provider to confirm with ABCAC instead", async () => {
    const printed = await printedBy(
      (await import("@/app/(portal)/account/payments/page")).default as MemberPage,
      client((t) => (t === "profiles" ? { data: { first_name: "Fixture" } } : {})),
      { searchParams: {} },
    );
    expect(printed).toContain("Are you an approved CEU provider?");
    expect(printed).toContain("Contact ABCAC");
    // And the product itself is nowhere on the page.
    expect(printed).not.toContain("Annual Credential Fee");
  });

  it("encodes no invented eligibility rule — no provider column exists to read", () => {
    const source = read("src/lib/portal-routing.ts");
    // The gate reads the requested slug and nothing about the member.
    expect(source).toContain("if (productRequiresProviderEndorsement(input.slug)) return input.slug === input.highlightedSlug;");
    // Nothing in the applied migrations can express "is an approved provider",
    // so nothing here may claim to.
    const migrations = readdirSync(path.join(ROOT, "supabase", "migrations"))
      .filter((f) => f.endsWith(".sql"))
      .map((f) => readFileSync(path.join(ROOT, "supabase", "migrations", f), "utf8"))
      .join("\n");
    expect(migrations).not.toMatch(/ceu_provider_approved|is_ceu_provider|provider_status/);
  });
});
