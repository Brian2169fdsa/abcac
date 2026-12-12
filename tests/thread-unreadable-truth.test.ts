// ABCAC — an application thread that could not be READ is never drawn as a
// thread with nothing in it, and the member is handed a way out.
//
// ── What was measured before anything was changed ───────────────────────────
// Migration 076 creates `public.application_messages` and is UNAPPLIED in
// production, so every read and write in this feature answers PostgREST 42P01
// for all ~288 live members until the owner runs it. supabase-js RESOLVES that
// failure — `{ data: null, error }`, nothing thrown, no `catch` entered — so a
// panel built on `(data ?? [])` would say "no messages yet" on a help thread,
// which to a member reads as ABCAC has not replied to me and to the
// administrator as this member has not asked anything.
//
// The stack already refused to make either statement: every read binds `error`,
// the pages pass a load error down instead of an empty list, `markThreadRead`
// compares the rows it stamped against the rows it asked for, and the admin
// badge travels as `null` rather than 0. What it did NOT do:
//
//   1. It told the member to "refresh this page in a moment" and gave them no
//      other channel. On the one screen whose whole purpose is reaching ABCAC,
//      and under a failure that refreshing can never clear.
//   2. It showed the administrator the MEMBER's sentence — "nothing you sent
//      has been lost" — on a record where staff sent nothing and are looking at
//      what somebody else asked.
//   3. A read result said only `ok`, so a caller had to know the union to find
//      out whether a read answered. `unreadable: string[]` is this repo's
//      pattern for that (see src/lib/assistant/member-tools.ts) and is now on
//      both read results, always present.
//
// ── How this file proves it ─────────────────────────────────────────────────
// The thread panel is a CLIENT component with hooks, which the shared deep
// walker in tests/helpers/element-walk.ts degrades on — it walks props and
// never the component's output, so a page-level walk would "find" a sentence
// that never reached a screen. So the panel is rendered FOR REAL, through
// react-dom/server, and the assertions are on the HTML a browser would get. For
// the pages, the panel element the PAGE built is pulled out of the page's own
// tree and rendered the same way, so the chain page → panel → screen is proven
// end to end rather than at the prop boundary.
//
// Every case is tested in both directions: a read that did NOT answer must say
// so, and a read that answered with genuinely zero messages must still say "no
// messages yet". Refusing to make a true statement is as much a bug as making a
// false one.
//
// Every id and row below is invented. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";

// The portal and console pages are compiled with the classic JSX runtime and
// carry no `import React`, so the factory resolves against the global.
(globalThis as unknown as { React: typeof React }).React = React;

import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeClient, type FakeClient, type Op, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

const MEMBER = "00000000-0000-4000-8000-000000000003";
const APP = "11111111-0000-4000-8000-000000000001";
const EXAM = "22222222-0000-4000-8000-000000000002";

let active: FakeClient;
let clientThrows = false;

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => {
    if (clientThrows) throw new Error("supabase is not configured");
    return active.client;
  },
  createSupabaseAdminClient: () => active.client,
}));

vi.mock("next/headers", () => ({
  headers: () => ({ get: (name: string) => (name === "x-user-id" ? MEMBER : null) }),
  cookies: () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound() was called");
  },
  usePathname: () => "/account/applications",
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import {
  listThreadMessages,
  countUnreadForAdmin,
  countUnreadForMember,
  markThreadRead,
  THREAD_LOAD_ERROR,
  THREAD_LOAD_ERROR_STAFF,
} from "@/lib/application-threads-server";
import { APPLICATION_MESSAGES_TABLE, type ThreadMessageRow } from "@/lib/application-threads";
import { siteConfig } from "@/lib/site-config";
import { ApplicationThread } from "@/components/application-thread";
import { PortalShell } from "@/components/portal/portal-shell";

import MemberApplicationThreadPage from "@/app/(portal)/account/applications/[id]/page";
import MemberTestingThreadPage from "@/app/(portal)/account/testing/[id]/page";
import AdminApplicationDetail from "@/app/(admin)/admin/applications/[id]/page";
import AdminTestingDetail from "@/app/(admin)/admin/testing/[id]/page";
import PortalLayout from "@/app/(portal)/layout";

// ── The two sentences a panel must never swap ───────────────────────────────

/** True only where the read ANSWERED and found nothing. */
const EMPTY_MEMBER = "No messages yet. Ask anything about this application";
const EMPTY_ADMIN = "No messages yet on this record.";
/** True only where the read did NOT answer. */
const COULD_NOT_LOAD = "could not load the messages on this application";
const STAFF_COULD_NOT_READ = "messages on this record could not be read";
/** The member's half of THREAD_LOAD_ERROR, which must not reach a staff screen. */
const MEMBER_VOICE = "nothing you sent has been lost";

const ROOT = path.join(__dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const code = (f: string) => blankComments(read(f));
const LIB = "src/lib/application-threads-server.ts";
const PANEL = "src/components/application-thread.tsx";
const PORTAL_LAYOUT = "src/app/(portal)/layout.tsx";

/** PostgREST's answer while migration 076 is unapplied. */
const TABLE_MISSING = {
  code: "42P01",
  message: 'relation "public.application_messages" does not exist',
  details: null,
  hint: null,
};

function client(resultFor: (table: string, op: Op) => QueryResult) {
  active = makeClient({ id: MEMBER }, resultFor);
  return active;
}

/** The thread table answers; everything else on the page is readable. */
function threadAnswers(rows: unknown[]): (table: string, op: Op) => QueryResult {
  return (table) =>
    table === APPLICATION_MESSAGES_TABLE
      ? { data: rows, error: null, count: rows.length }
      : pageRow(table);
}

/** The thread table does not answer; everything else on the page is readable. */
function threadRefuses(): (table: string, op: Op) => QueryResult {
  return (table) =>
    table === APPLICATION_MESSAGES_TABLE
      ? { data: null, error: TABLE_MISSING, count: null }
      : pageRow(table);
}

const APPLICATION_ROW = {
  id: APP,
  member_id: MEMBER,
  app_type: "initial_cac",
  cert_type: "CAC",
  status: "submitted",
  submitted_at: "2026-11-01T00:00:00.000Z",
  member_notes: JSON.stringify({
    requestKind: "digital_application_packet",
    workflowTitle: "Initial CAC",
    submissionMode: "paper",
    documents: [],
    paperFileName: "packet.pdf",
  }),
  profiles: { first_name: "Test", last_name: "Applicant", email: "applicant@example.test" },
};

const TESTING_ROW = {
  id: EXAM,
  member_id: MEMBER,
  exam_code: "ADC",
  testing_mode: "remote",
  status: "paid",
  submitted_at: "2026-11-02T00:00:00.000Z",
  created_at: "2026-10-01T00:00:00.000Z",
  tester_first_name: "Test",
  tester_last_name: "Applicant",
  tester_email: "applicant@example.test",
  payment_status: "paid",
  supporting_documents: [],
};

function pageRow(table: string): QueryResult {
  if (table === "applications") return { data: APPLICATION_ROW, error: null };
  if (table === "testing_requests") return { data: TESTING_ROW, error: null };
  if (table === "profiles") {
    return { data: { first_name: "Test", last_name: "Applicant", portal_role: "member" }, error: null };
  }
  return { data: [], error: null, count: 0 };
}

const A_REPLY: ThreadMessageRow = {
  id: "msg-1",
  application_id: APP,
  testing_request_id: null,
  member_id: MEMBER,
  author_id: "staff-1",
  author_name: "ABCAC Administrator",
  author_role: "admin",
  body: "Your packet is in the review queue.",
  read_by_member_at: null,
  read_by_admin_at: "2026-12-01T00:00:00.000Z",
  created_at: "2026-12-01T00:00:00.000Z",
};

/** The text a browser would show, from real HTML rather than a props walk. */
const panelText = (element: React.ReactElement): string =>
  renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

function renderPanel(props: {
  messages: ThreadMessageRow[];
  side: "member" | "admin";
  loadError?: string | null;
  readStampError?: string | null;
}): string {
  return panelText(
    React.createElement(ApplicationThread, {
      ...props,
      post: async () => ({ ok: true as const }),
    }),
  );
}

/**
 * The panel element the PAGE built, rendered for real.
 *
 * Not a props assertion: the element's `type` is the actual component and its
 * props are the page's own, so what comes back is the HTML this page would
 * serve. Without this step a page-level assertion would be satisfied by a
 * string that merely travelled as a prop — which is the one thing the house
 * rule forbids, because the shared walker cannot render a hook component.
 */
function findPanel(node: unknown, depth = 0): React.ReactElement | null {
  if (depth > 60 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findPanel(child, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type === ApplicationThread) return element as unknown as React.ReactElement;
  if (element.props) {
    for (const value of Object.values(element.props)) {
      const hit = findPanel(value, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

async function panelOnPage(tree: unknown): Promise<string> {
  const element = findPanel(await tree);
  expect(element, "the page did not mount an ApplicationThread").not.toBeNull();
  return panelText(element!);
}

let logged: string[] = [];
beforeEach(() => {
  clientThrows = false;
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. The read results carry `unreadable`, always, and it names the real table
// ─────────────────────────────────────────────────────────────────────────────

describe("a read says WHICH table did not answer", () => {
  it("names application_messages when the thread read did not answer", async () => {
    const fake = client(() => ({ data: null, error: TABLE_MISSING }));
    const result = await listThreadMessages(fake.client as never, { kind: "application", id: APP });
    expect(result.ok).toBe(false);
    expect(result.unreadable).toEqual([APPLICATION_MESSAGES_TABLE]);
    // The name it reports is the table it actually queried, not a second
    // spelling that could drift away from it.
    expect(fake.callsFor(APPLICATION_MESSAGES_TABLE, "select").length).toBe(1);
  });

  it("reports an EMPTY list of unreadable tables when the read answered with nothing", async () => {
    const fake = client(() => ({ data: [], error: null }));
    const result = await listThreadMessages(fake.client as never, { kind: "application", id: APP });
    expect(result).toEqual({ ok: true, messages: [], unreadable: [] });
  });

  it("reports an empty list when the read answered with messages", async () => {
    const fake = client(() => ({ data: [A_REPLY], error: null }));
    const result = await listThreadMessages(fake.client as never, { kind: "application", id: APP });
    expect(result.ok).toBe(true);
    expect(result.unreadable).toEqual([]);
  });

  it("carries the same list on the member's badge count, both ways", async () => {
    const broken = client(() => ({ data: null, error: TABLE_MISSING, count: null }));
    const failed = await countUnreadForMember(broken.client as never, MEMBER, "application");
    expect(failed.ok).toBe(false);
    expect(failed.unreadable).toEqual([APPLICATION_MESSAGES_TABLE]);

    const fine = client(() => ({ data: null, error: null, count: 0 }));
    expect(await countUnreadForMember(fine.client as never, MEMBER, "application")).toEqual({
      ok: true,
      count: 0,
      unreadable: [],
    });
  });

  it("carries the same list on ABCAC's badge count, both ways", async () => {
    const broken = client(() => ({ data: null, error: TABLE_MISSING, count: null }));
    const failed = await countUnreadForAdmin(broken.client as never);
    expect(failed.ok).toBe(false);
    expect(failed.unreadable).toEqual([APPLICATION_MESSAGES_TABLE]);

    const fine = client(() => ({ data: null, error: null, count: 4 }));
    expect(await countUnreadForAdmin(fine.client as never)).toEqual({
      ok: true,
      count: 4,
      unreadable: [],
    });
  });

  it("declares the list as required, so a caller cannot read a missing one as 'probably fine'", () => {
    const lib = code(LIB);
    expect(lib).toContain("export type ThreadReadReport = { unreadable: string[] };");
    // `unreadable?: string[]` would make every call site's omission legal.
    expect(lib).not.toMatch(/unreadable\?\s*:/);
    expect(lib).toContain("export type ListThreadResult = ThreadReadReport &");
    expect(lib).toContain("export type UnreadCountResult = ThreadReadReport &");
  });

  it("keeps the reported name and the queried table in one place", () => {
    expect(APPLICATION_MESSAGES_TABLE).toBe("application_messages");
    expect(code(LIB)).toContain('.from("application_messages")');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. What the panel actually DRAWS — real HTML, both directions, both sides
// ─────────────────────────────────────────────────────────────────────────────

describe("the member's panel, when the thread could not be read", () => {
  const text = () => renderPanel({ messages: [], side: "member", loadError: THREAD_LOAD_ERROR });

  it("says the messages could not be loaded", () => {
    expect(text()).toContain(COULD_NOT_LOAD);
  });

  it("does NOT say there are no messages yet", () => {
    expect(text()).not.toContain(EMPTY_MEMBER);
    expect(text()).not.toContain("No messages yet");
  });

  it("gives the member a way to reach ABCAC that does not go through this panel", () => {
    const shown = text();
    expect(shown).toContain(siteConfig.contact.email);
    expect(shown).toContain(siteConfig.contact.phone);
  });

  it("says the fault is ours, not their application", () => {
    expect(text()).toContain("problem at our end, not with your application");
  });
});

describe("the member's panel, when the thread was read and is genuinely empty", () => {
  const text = () => renderPanel({ messages: [], side: "member", loadError: null });

  it("says there are no messages yet, because that is true", () => {
    expect(text()).toContain(EMPTY_MEMBER);
  });

  it("does NOT claim the messages could not be loaded", () => {
    expect(text()).not.toContain(COULD_NOT_LOAD);
  });

  it("does NOT hand out the emergency contact route on a working empty thread", () => {
    const shown = text();
    expect(shown).not.toContain(siteConfig.contact.email);
    expect(shown).not.toContain(siteConfig.contact.phone);
  });
});

describe("the member's panel, when the thread has messages in it", () => {
  const text = () => renderPanel({ messages: [A_REPLY], side: "member", loadError: null });

  it("prints the reply and its byline", () => {
    const shown = text();
    expect(shown).toContain("Your packet is in the review queue.");
    expect(shown).toContain("ABCAC Administrator");
  });

  it("says neither of the two empty-thread sentences", () => {
    const shown = text();
    expect(shown).not.toContain("No messages yet");
    expect(shown).not.toContain(COULD_NOT_LOAD);
  });
});

describe("the administrator's panel, when the thread could not be read", () => {
  const text = () => renderPanel({ messages: [], side: "admin", loadError: THREAD_LOAD_ERROR_STAFF });

  it("says the messages could not be read", () => {
    expect(text()).toContain(STAFF_COULD_NOT_READ);
  });

  it("says in so many words that this is not a record with no questions on it", () => {
    expect(text()).toContain("not a statement that the member has asked nothing");
  });

  it("does NOT say there are no messages on this record", () => {
    expect(text()).not.toContain(EMPTY_ADMIN);
  });

  it("does not read the member's sentence back to staff", () => {
    const shown = text();
    expect(shown).not.toContain(MEMBER_VOICE);
    // Staff are ABCAC; telling them how to email ABCAC is noise.
    expect(shown).not.toContain(siteConfig.contact.email);
  });
});

describe("the administrator's panel, when the thread was read and is genuinely empty", () => {
  const text = () => renderPanel({ messages: [], side: "admin", loadError: null });

  it("says there are no messages on this record, because that is true", () => {
    expect(text()).toContain(EMPTY_ADMIN);
  });

  it("does NOT claim the messages could not be read", () => {
    expect(text()).not.toContain(STAFF_COULD_NOT_READ);
  });
});

describe("the read-stamp caveat is a caveat, not a load failure", () => {
  it("shows the stamp warning above a thread that loaded fine", () => {
    const shown = renderPanel({
      messages: [A_REPLY],
      side: "member",
      loadError: null,
      readStampError: "Some of these messages could not be marked as read",
    });
    expect(shown).toContain("could not be marked as read");
    expect(shown).toContain("Your packet is in the review queue.");
    expect(shown).not.toContain(COULD_NOT_LOAD);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The four pages, panel pulled from the page's own tree and rendered
// ─────────────────────────────────────────────────────────────────────────────

const MEMBER_PAGES = [
  { label: "member application thread", page: MemberApplicationThreadPage, id: APP },
  { label: "member exam registration thread", page: MemberTestingThreadPage, id: EXAM },
] as const;

describe.each(MEMBER_PAGES)("$label", ({ page, id }) => {
  it("tells the member the messages could not be loaded, and how to reach ABCAC", async () => {
    client(threadRefuses());
    const shown = await panelOnPage(page({ params: { id } }));
    expect(shown).toContain(COULD_NOT_LOAD);
    expect(shown).toContain(siteConfig.contact.email);
    expect(shown).toContain(siteConfig.contact.phone);
    expect(shown).not.toContain("No messages yet");
  });

  it("still says 'no messages yet' when the read answered and the thread is empty", async () => {
    client(threadAnswers([]));
    const shown = await panelOnPage(page({ params: { id } }));
    expect(shown).toContain(EMPTY_MEMBER);
    expect(shown).not.toContain(COULD_NOT_LOAD);
    expect(shown).not.toContain(siteConfig.contact.email);
  });

  it("logs the database's own words and shows the member none of them", async () => {
    client(threadRefuses());
    const shown = await panelOnPage(page({ params: { id } }));
    // console.error JSON-escapes quotes, so assert on an unquoted fragment.
    expect(logged.join("\n")).toContain("does not exist");
    expect(shown).not.toContain("does not exist");
    expect(shown).not.toContain("42P01");
    expect(shown).not.toContain("relation");
  });

  it("does not stamp the thread read when it could not be read", async () => {
    const fake = client(threadRefuses());
    await panelOnPage(page({ params: { id } }));
    expect(fake.callsFor(APPLICATION_MESSAGES_TABLE, "update")).toEqual([]);
  });
});

const ADMIN_PAGES = [
  { label: "admin application detail", page: AdminApplicationDetail, id: APP },
  { label: "admin exam registration detail", page: AdminTestingDetail, id: EXAM },
] as const;

describe.each(ADMIN_PAGES)("$label", ({ page, id }) => {
  it("tells staff the thread could not be read, in staff's own words", async () => {
    client(threadRefuses());
    const shown = await panelOnPage(page({ params: { id } }));
    expect(shown).toContain(STAFF_COULD_NOT_READ);
    expect(shown).toContain("not a statement that the member has asked nothing");
    expect(shown).not.toContain(MEMBER_VOICE);
    expect(shown).not.toContain(EMPTY_ADMIN);
  });

  it("still says the record has no messages when the read answered and it has none", async () => {
    client(threadAnswers([]));
    const shown = await panelOnPage(page({ params: { id } }));
    expect(shown).toContain(EMPTY_ADMIN);
    expect(shown).not.toContain(STAFF_COULD_NOT_READ);
  });

  it("shows staff no Postgres text, and logs it instead", async () => {
    client(threadRefuses());
    const shown = await panelOnPage(page({ params: { id } }));
    expect(logged.join("\n")).toContain("does not exist");
    expect(shown).not.toContain("does not exist");
    expect(shown).not.toContain("42P01");
  });

  it("does not stamp the thread read when it could not be read", async () => {
    const fake = client(threadRefuses());
    await panelOnPage(page({ params: { id } }));
    expect(fake.callsFor(APPLICATION_MESSAGES_TABLE, "update")).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. The member's chrome badge: a dash, never a silent nothing
// ─────────────────────────────────────────────────────────────────────────────

function badgeProps(tree: unknown): Record<string, unknown> {
  return (tree as { props?: Record<string, unknown> }).props ?? {};
}

describe("the member's unread badge when the count could not be had", () => {
  it("draws a dash, not an absent badge, for a resolved count error", async () => {
    client(threadRefuses());
    const tree = await PortalLayout({ children: null });
    const props = badgeProps(tree);
    expect(props.applicationThreadUnread).toBeNull();
    expect(props.testingThreadUnread).toBeNull();
    expect(panelText(React.createElement(PortalShell, props as never))).toContain("—");
  });

  it("draws a dash for a THROWN fault too — an absent badge reads as 'no replies'", async () => {
    clientThrows = true;
    const tree = await PortalLayout({ children: null });
    const props = badgeProps(tree);
    expect(props.applicationThreadUnread).toBeNull();
    expect(props.testingThreadUnread).toBeNull();
  });

  it("draws NO badge for a genuine zero, because zero replies is not news", async () => {
    client(threadAnswers([]));
    const tree = await PortalLayout({ children: null });
    const props = badgeProps(tree);
    expect(props.applicationThreadUnread).toBe(0);
    expect(props.testingThreadUnread).toBe(0);
  });

  it("decides the thrown-fault case from whether a member was seen, not from the count", () => {
    const layout = code(PORTAL_LAYOUT);
    expect(layout).toContain("seenMember = Boolean(userId);");
    expect(layout).toMatch(/if \(seenMember\) \{\s*applicationThreadUnread = applicationThreadUnread \?\? null;/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Marking read cannot claim a stamp it did not make — and does not cry wolf
// ─────────────────────────────────────────────────────────────────────────────

describe("marking a thread read", () => {
  const unread: ThreadMessageRow[] = [{ ...A_REPLY, read_by_member_at: null }];

  it("says so when the UPDATE matched nothing, which is not an error at all", async () => {
    const fake = client(() => ({ data: [], error: null }));
    const result = await markThreadRead(fake.client as never, "member", unread);
    expect(result.attempted).toBe(1);
    expect(result.stamped).toBe(0);
    expect(result.error).toBeTruthy();
  });

  it("says so when the table is not there", async () => {
    const fake = client(() => ({ data: null, error: TABLE_MISSING }));
    const result = await markThreadRead(fake.client as never, "member", unread);
    expect(result.stamped).toBe(0);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain("does not exist");
  });

  it("does NOT cry wolf when the stamp landed", async () => {
    const fake = client(() => ({ data: [{ id: A_REPLY.id }], error: null }));
    expect(await markThreadRead(fake.client as never, "member", unread)).toEqual({
      attempted: 1,
      stamped: 1,
      error: null,
    });
  });

  it("does NOT cry wolf when there was nothing unread to stamp", async () => {
    const fake = client(() => ({ data: null, error: TABLE_MISSING }));
    expect(await markThreadRead(fake.client as never, "member", [])).toEqual({
      attempted: 0,
      stamped: 0,
      error: null,
    });
    expect(fake.callsFor(APPLICATION_MESSAGES_TABLE, "update")).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. House rules the panel's new copy must keep
// ─────────────────────────────────────────────────────────────────────────────

describe("the panel's copy", () => {
  it("takes the contact details from site-config rather than retyping them", () => {
    const panel = code(PANEL);
    expect(panel).toContain("siteConfig.contact.email");
    expect(panel).toContain("siteConfig.contact.phone");
    expect(panel).not.toContain("480-980-1770");
    expect(panel).not.toContain("abcac@abcac.org");
  });

  it("renders every date through @/lib/format", () => {
    const panel = code(PANEL);
    expect(panel).toContain("formatDateTime(");
    expect(panel).not.toContain("toLocaleDateString");
    expect(panel).not.toContain("toLocaleString");
  });

  it("a sentence that exists only in a comment cannot satisfy these assertions", () => {
    const raw = read(PANEL);
    expect(raw).toContain("WHERE A MEMBER GOES WHEN THIS PANEL IS THE THING THAT IS BROKEN");
    expect(blankComments(raw)).not.toContain("WHERE A MEMBER GOES WHEN THIS PANEL IS THE THING");
  });
});
