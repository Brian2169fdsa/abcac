// ABCAC — the packet's sentence is shown only where there IS a packet.
//
// ── The defect ──────────────────────────────────────────────────────────────
// src/lib/member-safe-error.ts held ONE read-failure sentence:
//
//   "We could not load your saved packet just now. Refresh this page in a
//    moment — nothing you have saved has been lost. Do not start over."
//
// It is the right sentence for exactly one screen: /account/forms, the digital
// application packet, where a member is part-way through typing and the only
// instruction that matters is "do not start over". It was the mask on twenty
// more member pages, and on none of those is there a packet or anything to
// start over: /account/certifications, /account/invoices, /account/ceus,
// /account/documents, /account/notifications, the dashboard, and the rest. A
// member whose certification list failed to load was told their SAVED PACKET
// could not be read — a sentence about a different object, on a page with no
// form on it, which reads as a glitch rather than as "reload before you
// believe this screen". That one takeaway is the whole job of the banner, and
// the wrong noun is what stopped it landing.
//
// ── Why a sentence, and not an empty list, is the fix at all ───────────────
// supabase-js RESOLVES a failed query: `const { data } = await sb.from(...)`
// yields `data: null` and throws nothing, so a failed read renders the page's
// ordinary empty state and reads to the member as a FACT about their record.
// The mask is what distinguishes the two, so the mask being about the wrong
// thing is not a cosmetic complaint.
//
// ── What this file proves ──────────────────────────────────────────────────
//   1. THE INVARIANT, over the whole of src/: no file outside the packet's own
//      three may so much as name MEMBER_LOAD_ERROR. This is the regression the
//      change exists to prevent, and it is enumerated rather than listed, so a
//      new page that reaches for the packet sentence fails here.
//   2. The three sentences' contracts: the packet one is UNCHANGED (it was
//      correct), and the two new ones carry no packet wording while still
//      saying the screen could not be read, that this is not a claim about the
//      member's record, and what to do next.
//   3. BOTH DIRECTIONS for the five pages whose read-failure render is not
//      already covered in tests/member-silent-failures.test.ts: the read failed
//      → the page shows its sentence; the read answered and found nothing →
//      the page shows its ordinary empty-state copy and no failure sentence
//      anywhere. The second half is what catches a mask wired in
//      unconditionally.
//   4. The three non-rendering call sites — the portal chrome, the
//      notifications library and the client-side message panel — name the
//      right constant, checked in the one way each of them can be.
//
// There is no jsdom and no react-testing-library (project rule): each page is
// an async server component, so it is invoked as the plain function it is and
// the element tree it RETURNS is walked for the strings it would print.
//
// Every id and name below is invented. No real member data appears.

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

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** The signed-in member for every page test. Invented; not a real member id. */
const MEMBER_ID = "00000000-0000-4000-8000-000000000031";

let active: FakeClient;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => active.client,
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER_ID : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

import {
  MEMBER_LOAD_ERROR,
  MEMBER_READ_ERROR,
  MEMBER_MESSAGES_LOAD_ERROR,
  MEMBER_SAVE_ERROR,
} from "@/lib/member-safe-error";

import AccountActivityPage from "@/app/(portal)/account/activity/page";
import AccountDocumentsPage from "@/app/(portal)/account/documents/page";
import AccountCertificationPage from "@/app/(portal)/account/certification/page";
import AccountApplicationThreadPage from "@/app/(portal)/account/applications/[id]/page";
import AccountTestingThreadPage from "@/app/(portal)/account/testing/[id]/page";

// ── The sentinel ───────────────────────────────────────────────────────────
// A real PostgREST failure shape, distinctive enough that finding its message
// in a rendered tree can only mean a leak.
const PG_MESSAGE = 'relation "certifications" does not exist';
const dbError = () => ({
  code: "42P01",
  message: PG_MESSAGE,
  details: "Failing statement: select * from certifications",
  hint: null,
});

/** Words only a database writes. */
const DB_WORDS = /relation "|does not exist|PGRST|42P01|Failing statement/i;

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE INVARIANT. The packet sentence lives on the packet's pages only.
// ═══════════════════════════════════════════════════════════════════════════

/** Every .ts/.tsx file under src/, repository-relative, forward-slashed. */
function sourceFiles(): string[] {
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(path.join(ROOT, rel))) {
      const next = path.join(rel, entry);
      if (statSync(path.join(ROOT, next)).isDirectory()) walk(next);
      else if (next.endsWith(".ts") || next.endsWith(".tsx")) found.push(next);
    }
  };
  walk("src");
  return found.map((f) => f.split(path.sep).join("/")).sort();
}

/**
 * The files whose CODE may name MEMBER_LOAD_ERROR, each with the packet it is
 * about. Comments are blanked before the scan, so the long explanation in
 * member-safe-error.ts that names the constant does not register anywhere — a
 * file earns a place here by USING it.
 *
 * `src/app/(portal)/account/forms/**` is the digital application packet. Its
 * two files are the only member surfaces where "nothing you have saved has
 * been lost. Do not start over." describes what the member is actually doing.
 */
const PACKET_FILES: Record<string, string> = {
  "src/lib/member-safe-error.ts": "declares it.",
  "src/app/(portal)/account/forms/page.tsx":
    "the packet page itself: the member is part-way through an application and the banner's job is to stop them starting it again.",
  "src/app/(portal)/account/forms/actions.ts":
    "the packet's own server actions — the read that fails is the packet row.",
  "src/components/digital-application-workspace.tsx":
    "the packet workspace, rendered only by account/forms/page.tsx. The `loadFailed` it masks is the packet's own load, so the sentence is about the thing on the screen.",
};

const FILES = sourceFiles();

/** Which files' code names MEMBER_LOAD_ERROR, comments excluded. */
function packetSentenceUsers(): string[] {
  return FILES.filter((f) => /\bMEMBER_LOAD_ERROR\b/.test(blankComments(read(f))));
}

describe("the inventory this invariant is built on", () => {
  it("walked the source tree", () => {
    expect(FILES.length).toBeGreaterThanOrEqual(300);
    expect(FILES).toContain("src/lib/member-safe-error.ts");
    expect(FILES).toContain("src/app/(portal)/account/certifications/page.tsx");
  });

  it("the scanner finds the constant in code and ignores it in a comment", () => {
    // The positive control. Without it the sweep below could pass by matching
    // nothing at all, and the comment half matters because member-safe-error.ts
    // explains MEMBER_LOAD_ERROR at length right beside MEMBER_READ_ERROR.
    expect(/\bMEMBER_LOAD_ERROR\b/.test(blankComments('const x = MEMBER_LOAD_ERROR;'))).toBe(true);
    expect(/\bMEMBER_LOAD_ERROR\b/.test(blankComments('// about MEMBER_LOAD_ERROR\n'))).toBe(false);
    expect(/\bMEMBER_LOAD_ERROR\b/.test(blankComments('/** see MEMBER_LOAD_ERROR */\n'))).toBe(false);
  });

  it("every allowed file really does still use it", () => {
    // So the allowlist cannot rot into permission for files that have moved on.
    const users = packetSentenceUsers();
    for (const file of Object.keys(PACKET_FILES)) expect(users, file).toContain(file);
  });

  it("every allowed file carries a reason naming the packet", () => {
    for (const [file, reason] of Object.entries(PACKET_FILES)) {
      if (file === "src/lib/member-safe-error.ts") continue; // it is the declaration
      expect(reason.length, file).toBeGreaterThan(60);
      expect(reason, file).toMatch(/packet/i);
    }
  });
});

describe("no page outside the packet uses the packet-worded sentence", () => {
  it("THE INVARIANT: MEMBER_LOAD_ERROR is named by the packet's files and nothing else", () => {
    const offenders = packetSentenceUsers().filter((f) => !(f in PACKET_FILES));
    expect(
      offenders,
      "These files mask a member read failure with the APPLICATION PACKET's sentence — "
        + '"We could not load your saved packet just now ... Do not start over." — on a screen '
        + "with no packet on it. Use MEMBER_READ_ERROR (or a sentence named for that screen's "
        + "own subject) instead:\n"
        + offenders.join("\n"),
    ).toEqual([]);
  });

  it("and no page retypes its words instead of importing it", () => {
    // The same defect, spelled out rather than imported. Only the module that
    // declares the sentence may contain it.
    const literal = FILES.filter((f) => f !== "src/lib/member-safe-error.ts")
      .filter((f) => /saved packet just now|Do not start over/.test(read(f)));
    expect(literal).toEqual([]);
  });

  it("the member portal did not lose its read masks in the swap", () => {
    // The opposite failure: DELETING a mask also satisfies the invariant above,
    // and leaves a failed read rendering as an ordinary empty state again. The
    // per-page proof is the rendered both-directions suite below and in
    // tests/member-silent-failures.test.ts; this is the cheap population check
    // that the replacement reached the whole portal and not three pages of it.
    const using = FILES.filter((f) => f.startsWith("src/app/(portal)/"))
      .filter((f) => /\bMEMBER_READ_ERROR\b/.test(blankComments(read(f))));
    expect(using.length).toBeGreaterThanOrEqual(19);
    for (const file of [
      "src/app/(portal)/account/certifications/page.tsx",
      "src/app/(portal)/account/invoices/page.tsx",
      "src/app/(portal)/account/ceus/page.tsx",
      "src/app/(portal)/account/notifications/page.tsx",
      "src/app/(portal)/account/experience/page.tsx",
      "src/app/(portal)/account/page.tsx",
    ]) {
      expect(using, file).toContain(file);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. The three sentences' contracts.
// ═══════════════════════════════════════════════════════════════════════════

describe("the packet sentence is left exactly as it was", () => {
  it("is word for word what it has always been", () => {
    // It was never the bug. Pinned verbatim so a future tidy-up cannot drift
    // the one sentence that IS correct for the packet.
    expect(MEMBER_LOAD_ERROR).toBe(
      "We could not load your saved packet just now. Refresh this page in a moment — nothing you have saved has been lost. Do not start over.",
    );
  });
});

describe("the non-packet read sentence says the three things it has to", () => {
  it("says the screen could not be read", () => {
    expect(MEMBER_READ_ERROR).toContain("could not load this page just now");
    expect(MEMBER_READ_ERROR).toContain("showing less than everything");
  });

  it("says in so many words that it is not a claim about the member's record", () => {
    expect(MEMBER_READ_ERROR).toContain("not a statement about what ABCAC holds on your record");
  });

  it("gives one next step", () => {
    // Case-insensitive: what has to hold is that the sentence tells the member
    // to reload, not where in it the clause happens to sit.
    expect(MEMBER_READ_ERROR).toMatch(/refresh this page in a moment/i);
  });

  it("mentions no packet and tells nobody to start over", () => {
    expect(MEMBER_READ_ERROR).not.toMatch(/packet/i);
    expect(MEMBER_READ_ERROR).not.toMatch(/start over/i);
  });

  it("is ABCAC's own plain English, with no database words in it", () => {
    expect(MEMBER_READ_ERROR).not.toMatch(DB_WORDS);
    expect(MEMBER_READ_ERROR).not.toMatch(/error|failed|null|query|table/i);
  });
});

describe("the message centre's sentence refuses both of its false readings", () => {
  it("says the messages could not be read", () => {
    expect(MEMBER_MESSAGES_LOAD_ERROR).toContain("could not load your messages just now");
  });

  it("denies that ABCAC has written nothing — the reading that stops them waiting", () => {
    expect(MEMBER_MESSAGES_LOAD_ERROR).toContain("not a statement that ABCAC has sent you none");
  });

  it("denies that their own message was lost — the reading that makes them send it twice", () => {
    expect(MEMBER_MESSAGES_LOAD_ERROR).toContain("nothing you have sent has been lost");
  });

  it("gives one next step, and mentions no packet", () => {
    expect(MEMBER_MESSAGES_LOAD_ERROR).toContain("refresh this page in a moment");
    expect(MEMBER_MESSAGES_LOAD_ERROR).not.toMatch(/packet|start over/i);
  });
});

describe("the four member sentences are four different sentences", () => {
  it("no one of them contains another", () => {
    const all = [MEMBER_SAVE_ERROR, MEMBER_LOAD_ERROR, MEMBER_READ_ERROR, MEMBER_MESSAGES_LOAD_ERROR];
    expect(new Set(all).size).toBe(4);
    for (const a of all) {
      for (const b of all) {
        if (a === b) continue;
        // Otherwise a `not.toContain` assertion anywhere in the suite could be
        // satisfied or broken by the wrong sentence.
        expect(a.includes(b), `${a.slice(0, 32)} contains ${b.slice(0, 32)}`).toBe(false);
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. BOTH DIRECTIONS, on the five pages not already rendered in
//    tests/member-silent-failures.test.ts.
// ═══════════════════════════════════════════════════════════════════════════

/** A client where every table reads EMPTY and nothing fails. */
function client(resolve: (table: string, op: Op) => QueryResult = () => ({})): FakeClient {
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
  return fake;
}

/** Every table empty; the named one fails with the Postgres sentinel. */
const failing = (table: string) => client((t) => (t === table ? { error: dbError() } : {}));

type MemberPage = (props: never) => Promise<unknown>;

async function printedBy(page: MemberPage, c: FakeClient, props: unknown = {}): Promise<string> {
  active = c;
  return deepPrintedStrings(await page(props as never)).join("\u0000");
}

interface Surface {
  label: string;
  page: MemberPage;
  props?: unknown;
  /** The table whose failure this surface must report. */
  table: string;
  /** The page's OWN sentence, written for this screen. */
  failure: string;
  /** The shared sentence it masks the failure with. */
  mask: string;
  /** What it says when the read ANSWERED and found nothing. */
  empty: string;
  /**
   * How the "found nothing" case has to be fed, where `{ data: [] }` is not
   * it. A `.maybeSingle()` read is `{ data: null }` when the row is absent, and
   * `[]` is a truthy object that the page would take for the row itself.
   */
  emptyResolve?: (table: string) => QueryResult;
  /** Something the surface always prints — proof the walk read it at all. */
  marker: string;
  /**
   * Set where the page prints its empty-state sentence on a FAILED read as
   * well as on an answered one.
   *
   * Only /account/activity does, and it is a pre-existing defect of the same
   * class, not something this change introduced or is scoped to fix: the ten
   * reads behind that feed all resolve to `null`, the feed is therefore empty,
   * and the timeline prints "No activity yet." underneath a banner that has
   * just said part of the history is missing. Every other page in the portal
   * branches its empty text on `loadError` (see /account/certifications,
   * /account/invoices, /account/requests). Recorded here rather than quietly
   * dropped, so the gap is visible and the assertion below still holds
   * everywhere else.
   */
  emptyAlsoShownOnFailure?: true;
}

const ABSENT_ROW = (table: string) => (t: string) => (t === table ? { data: null } : {});

const SURFACES: Surface[] = [
  {
    label: "/account/activity",
    page: AccountActivityPage as MemberPage,
    props: { searchParams: {} },
    table: "payments",
    failure: "Part of your history is missing from the list below",
    mask: MEMBER_READ_ERROR,
    empty: "No activity yet.",
    marker: "Your full ABCAC history",
    emptyAlsoShownOnFailure: true,
  },
  {
    label: "/account/documents",
    page: AccountDocumentsPage as MemberPage,
    table: "documents",
    failure: "The checklist below cannot be scored until your documents load",
    mask: MEMBER_READ_ERROR,
    empty: "No documents uploaded yet.",
    marker: "Documents",
  },
  {
    label: "/account/certification",
    page: AccountCertificationPage as MemberPage,
    table: "certifications",
    failure: "You can still start an application or a recertification below",
    mask: MEMBER_READ_ERROR,
    empty: "No ABCAC credential on file yet",
    marker: "Start or renew an ABCAC credential",
  },
  {
    label: "/account/applications/[id]",
    page: AccountApplicationThreadPage as MemberPage,
    props: { params: { id: "00000000-0000-4000-8000-0000000000a1" } },
    table: "applications",
    failure: "The details of this application are not shown below",
    mask: MEMBER_READ_ERROR,
    empty: "We have no application with that reference on your account.",
    emptyResolve: ABSENT_ROW("applications"),
    marker: "Application Messages",
  },
  {
    label: "/account/testing/[id]",
    page: AccountTestingThreadPage as MemberPage,
    props: { params: { id: "00000000-0000-4000-8000-0000000000a2" } },
    table: "testing_requests",
    failure: "The details of this exam registration are not shown below",
    mask: MEMBER_READ_ERROR,
    empty: "We have no exam registration with that reference on your account.",
    emptyResolve: ABSENT_ROW("testing_requests"),
    marker: "Exam Registration Messages",
  },
];

beforeEach(() => {
  active = client();
  // logAndMask writes the real detail to the server log. That is the point of
  // it; silence the noise so a failing assertion is readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the walk reads these pages at all", () => {
  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s renders its own copy",
    async (_label, surface) => {
      const printed = await printedBy(
        surface.page,
        client(surface.emptyResolve ?? (() => ({}))),
        surface.props ?? {},
      );
      expect(printed.length).toBeGreaterThan(50);
      expect(printed).toContain(surface.marker);
    },
  );

  it("the fake client really does hand a page an error", async () => {
    const c = failing("payments");
    const { error } = await c.client.from("payments").select("*");
    expect(error).toMatchObject({ message: PG_MESSAGE });
  });
});

describe("direction one — the read FAILED, so the page says so", () => {
  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s prints its own sentence and keeps rendering",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).toContain(surface.failure);
      expect(printed).toContain(surface.marker);
    },
  );

  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s masks it with the sentence that is true of THIS page, not the packet's",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).toContain(surface.mask);
      expect(printed).not.toContain(MEMBER_LOAD_ERROR);
      expect(printed).not.toContain("saved packet");
      expect(printed).not.toContain("Do not start over");
    },
  );

  it.each(SURFACES.filter((s) => !s.emptyAlsoShownOnFailure).map((s) => [s.label, s] as const))(
    "%s does not print its 'you have none' sentence",
    async (_label, surface) => {
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).not.toContain(surface.empty);
    },
  );

  it("the one exemption from that is the one named, and it is still exempt", () => {
    // A positive control for the filter above: if /account/activity were fixed
    // the flag would be stale, and if another page acquired the defect it would
    // fail the assertion rather than be quietly waved through here.
    expect(SURFACES.filter((s) => s.emptyAlsoShownOnFailure).map((s) => s.label)).toEqual([
      "/account/activity",
    ]);
  });

  it("/account/activity still says the read failed, under its own empty list", async () => {
    // What IS true of it today, pinned so the gap is not mistaken for silence:
    // the banner is there and names the consequence, and no packet wording is.
    const printed = await printedBy(
      AccountActivityPage as MemberPage,
      failing("payments"),
      { searchParams: {} },
    );
    expect(printed).toContain(MEMBER_READ_ERROR);
    expect(printed).toContain("Part of your history is missing from the list below");
    expect(printed).not.toContain(MEMBER_LOAD_ERROR);
  });

  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s shows the member no Postgres text, and logs it instead",
    async (_label, surface) => {
      const logged: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
      const printed = await printedBy(surface.page, failing(surface.table), surface.props ?? {});
      expect(printed).not.toMatch(DB_WORDS);
      expect(logged.join("\n")).toContain(PG_MESSAGE);
    },
  );
});

describe("direction two — the read ANSWERED and found nothing", () => {
  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s prints its ordinary empty state, because that is the true sentence",
    async (_label, surface) => {
      const printed = await printedBy(
        surface.page,
        client(surface.emptyResolve ?? (() => ({}))),
        surface.props ?? {},
      );
      expect(printed).toContain(surface.empty);
    },
  );

  it.each(SURFACES.map((s) => [s.label, s] as const))(
    "%s carries NO load-failure sentence anywhere on it",
    async (_label, surface) => {
      // The half that catches a mask wired in unconditionally: a page that
      // always prints the banner passes every assertion above and tells a
      // member with nothing on file that ABCAC could not be asked.
      const printed = await printedBy(
        surface.page,
        client(surface.emptyResolve ?? (() => ({}))),
        surface.props ?? {},
      );
      expect(printed).not.toContain(surface.failure);
      expect(printed).not.toContain(surface.mask);
      expect(printed).not.toContain(MEMBER_LOAD_ERROR);
      expect(printed).not.toContain(MEMBER_MESSAGES_LOAD_ERROR);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The three call sites that render no sentence of their own.
// ═══════════════════════════════════════════════════════════════════════════

describe("the portal chrome and the notifications library", () => {
  // Both call logAndMask for the LOG and discard the mask: the sidebar has
  // nowhere to say a read failed, and readNotifications hands its caller a
  // `failed` flag instead. The mask is still an argument a reader takes for the
  // member copy, so it must not be the packet's.
  const files = ["src/app/(portal)/layout.tsx", "src/lib/notifications.ts"];

  it.each(files)("%s names the non-packet sentence", (file) => {
    const code = blankComments(read(file));
    expect(code).toMatch(/\bMEMBER_READ_ERROR\b/);
    expect(code).not.toMatch(/\bMEMBER_LOAD_ERROR\b/);
  });

  it.each(files)("%s still routes the real detail to the log", (file) => {
    expect(blankComments(read(file))).toContain("logAndMask");
  });
});

describe("the member message centre", () => {
  // A hooked client component: there is no jsdom here, so what it prints is
  // asserted at the source. Its three states are in one ternary chain, and the
  // failure branch REPLACES "No messages yet." rather than sitting above it —
  // which is why this panel has a sentence of its own rather than the generic
  // one, and why both branches are pinned here.
  const panel = blankComments(read("src/components/messages-panel.tsx"));

  it("masks its failed read with the message-centre sentence", () => {
    expect(panel).toMatch(/\bMEMBER_MESSAGES_LOAD_ERROR\b/);
    expect(panel).not.toMatch(/\bMEMBER_LOAD_ERROR\b/);
  });

  it("logs the real reason through logAndMask", () => {
    expect(panel).toContain('logAndMask("account/messages:load"');
  });

  it("keeps 'No messages yet.' for the read that answered and found none", () => {
    expect(panel).toContain("No messages yet.");
    // And the two are alternatives, so neither can be shown for the other.
    const failureBranch = panel.indexOf("loadError ? (");
    const emptyBranch = panel.indexOf("No messages yet.");
    expect(failureBranch).toBeGreaterThan(-1);
    expect(failureBranch).toBeLessThan(emptyBranch);
  });
});
