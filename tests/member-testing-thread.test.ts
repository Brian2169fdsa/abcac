import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeClient, type FakeClient, type QueryResult } from "./helpers/supabase-fake";
import { blankComments } from "./helpers/supabase-queries";

/**
 * The member's end of an EXAM REGISTRATION thread.
 *
 * Why this file exists on top of tests/admin-application-thread.test.ts and
 * tests/application-threads-server.test.ts: the data layer has handled
 * `{ kind: "testing_request" }` since migration 076 and the administrator's
 * side has been mounted since #250, but nothing mounted it for the member. A
 * member could be sent a reply about their exam that they had no screen to
 * read. What is tested here is the half that was missing, and the two places it
 * could go wrong quietly:
 *
 *  - THE SUBJECT. The id arrives in a URL segment. If the action ever took the
 *    subject KIND from its caller too, a crafted call could aim a message at an
 *    application. The action names one kind, literally, and these tests pin
 *    both subject columns on the insert — the one that applies and the explicit
 *    null.
 *
 *  - THE BADGE. `countUnreadForMember` counted every thread a member had. With
 *    exam threads now reachable, one total would park an exam reply's count on
 *    Application Status, where opening the page clears nothing — so the member
 *    would see a badge that never goes away. The count is now scoped by
 *    subject, and each badge sits on the page that can clear it.
 *
 * Invented ids only — no real member data.
 */

const MEMBER = "cccccccc-0000-4000-8000-000000000003";
const EXAM = "bbbbbbbb-0000-4000-8000-000000000002";

vi.mock("@/lib/auth/current-user", () => ({
  requireUserId: async () => MEMBER,
  optionalUserId: () => MEMBER,
}));

const serverRef = { current: null as FakeClient | null };
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => {
    throw new Error("the member's thread must not use the service role");
  },
}));

const revalidated: string[] = [];
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => {
    revalidated.push(p);
  },
}));

const { postMemberTestingMessage } = await import(
  "@/app/(portal)/account/testing/[id]/actions"
);
const { countUnreadForMember } = await import("@/lib/application-threads-server");

const ROOT = path.join(__dirname, "..");
const PAGE = "src/app/(portal)/account/testing/[id]/page.tsx";
const ACTION = "src/app/(portal)/account/testing/[id]/actions.ts";
const LIST = "src/app/(portal)/account/testing/page.tsx";
const LAYOUT = "src/app/(portal)/layout.tsx";
const SHELL = "src/components/portal/portal-shell.tsx";
const NAV = "src/components/portal/portal-nav-config.ts";
const LIB = "src/lib/application-threads-server.ts";

const src = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const code = (f: string) => blankComments(src(f));

function serverClient(resultFor: (table: string, op: string) => QueryResult) {
  serverRef.current = makeClient({ id: MEMBER }, resultFor as never);
  return serverRef.current;
}

const INSERTED = {
  id: "m1",
  application_id: null,
  testing_request_id: EXAM,
  member_id: MEMBER,
  author_id: MEMBER,
  author_name: "Test Member",
  author_role: "member",
  body: "Has my exam been booked?",
  read_by_member_at: null,
  read_by_admin_at: null,
  created_at: "2026-12-12T10:00:00.000Z",
};

beforeEach(() => {
  revalidated.length = 0;
  serverRef.current = null;
});

describe("posting on an exam registration thread", () => {
  it("writes the exam subject, and an explicit null for the other column", async () => {
    const fake = serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert") return { data: INSERTED, error: null };
      return { data: null, error: null };
    });
    const result = await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    expect(result).toEqual({ ok: true });

    const inserts = fake.callsFor("application_messages", "insert");
    expect(inserts).toHaveLength(1);
    const payload = inserts[0].payload as Record<string, unknown>;
    expect(payload.testing_request_id).toBe(EXAM);
    // Present and null, not absent: 076 CHECKs that exactly one is set, and an
    // absent column would be the database's default rather than this decision.
    expect("application_id" in payload).toBe(true);
    expect(payload.application_id).toBeNull();
  });

  it("posts as the member and never as the administrator", async () => {
    const fake = serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert") return { data: INSERTED, error: null };
      return { data: null, error: null };
    });
    await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(payload.author_role).toBe("member");
    expect(payload.author_id).toBe(MEMBER);
  });

  it("never sends member_id — 076's trigger derives it from the parent record", async () => {
    const fake = serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert") return { data: INSERTED, error: null };
      return { data: null, error: null };
    });
    await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect("member_id" in payload).toBe(false);
  });

  it("still posts when the byline read fails, with no name rather than no message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = serverClient((table, op) => {
      if (table === "profiles") return { data: null, error: { message: "profiles unreachable" } };
      if (table === "application_messages" && op === "insert")
        return { data: { ...INSERTED, author_name: null }, error: null };
      return { data: null, error: null };
    });
    const result = await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    // Refusing someone's question because we could not look up their own name
    // would be the worse failure by a distance.
    expect(result).toEqual({ ok: true });
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(payload.author_name).toBeNull();
    warn.mockRestore();
  });

  it("refuses an empty body without touching the table", async () => {
    const fake = serverClient(() => ({ data: null, error: null }));
    const result = await postMemberTestingMessage(EXAM, "   ");
    expect(result.ok).toBe(false);
    expect(fake.callsFor("application_messages", "insert")).toHaveLength(0);
  });

  it("refuses a failed insert", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert")
        return { data: null, error: { message: "RLS refused" } };
      return { data: null, error: null };
    });
    const result = await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toContain("RLS");
    warn.mockRestore();
  });

  it("refuses a rowless insert — nothing came back, so 'sent' would be a lie", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert") return { data: null, error: null };
      return { data: null, error: null };
    });
    const result = await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    expect(result.ok).toBe(false);
    warn.mockRestore();
  });

  it("revalidates the thread page and the list it is reached from", async () => {
    serverClient((table, op) => {
      if (table === "profiles") return { data: { first_name: "Test", last_name: "Member" }, error: null };
      if (table === "application_messages" && op === "insert") return { data: INSERTED, error: null };
      return { data: null, error: null };
    });
    await postMemberTestingMessage(EXAM, "Has my exam been booked?");
    expect(revalidated).toEqual([`/account/testing/${EXAM}`, "/account/testing"]);
  });
});

describe("the unread count, scoped by subject", () => {
  it("counts only application threads when asked for applications", async () => {
    const fake = makeClient({ id: MEMBER }, (() => ({ data: null, error: null, count: 2 })) as never);
    const result = await countUnreadForMember(fake.client as never, MEMBER, "application");
    expect(result).toEqual({ ok: true, count: 2, unreadable: [] });
    expect(
      fake.filtersFor("application_messages", "not.is").map((f) => [f.col, f.val]),
    ).toEqual([["application_id", null]]);
  });

  it("counts only exam threads when asked for exam registrations", async () => {
    const fake = makeClient({ id: MEMBER }, (() => ({ data: null, error: null, count: 5 })) as never);
    const result = await countUnreadForMember(fake.client as never, MEMBER, "testing_request");
    expect(result).toEqual({ ok: true, count: 5, unreadable: [] });
    expect(
      fake.filtersFor("application_messages", "not.is").map((f) => [f.col, f.val]),
    ).toEqual([["testing_request_id", null]]);
  });

  it("still counts everything when no kind is given", async () => {
    const fake = makeClient({ id: MEMBER }, (() => ({ data: null, error: null, count: 7 })) as never);
    const result = await countUnreadForMember(fake.client as never, MEMBER);
    expect(result).toEqual({ ok: true, count: 7, unreadable: [] });
    expect(fake.filtersFor("application_messages", "not.is")).toEqual([]);
  });

  it("keeps the other three filters whichever kind is asked for", async () => {
    for (const kind of ["application", "testing_request"] as const) {
      const fake = makeClient({ id: MEMBER }, (() => ({ data: null, error: null, count: 1 })) as never);
      await countUnreadForMember(fake.client as never, MEMBER, kind);
      expect(fake.filtersFor("application_messages", "eq").map((f) => [f.col, f.val])).toEqual([
        ["member_id", MEMBER],
      ]);
      // NEQ, not eq: a member's own messages are never unread mail from themselves.
      expect(fake.filtersFor("application_messages", "neq").map((f) => [f.col, f.val])).toEqual([
        ["author_role", "member"],
      ]);
      expect(fake.filtersFor("application_messages", "is").map((f) => [f.col, f.val])).toEqual([
        ["read_by_member_at", null],
      ]);
    }
  });

  it("reports a failed scoped count as a failure, not as zero", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = makeClient(
      { id: MEMBER },
      (() => ({ data: null, error: { message: "count refused" }, count: null })) as never,
    );
    const result = await countUnreadForMember(fake.client as never, MEMBER, "testing_request");
    // `count ?? 0` on a failed count is how a badge turns an outage into a
    // confident "nothing waiting".
    expect(result.ok).toBe(false);
    warn.mockRestore();
  });

  it("branches on literal column names rather than computing one", () => {
    const lib = code(LIB);
    expect(lib).toContain('scoped.not("application_id", "is", null)');
    expect(lib).toContain('scoped.not("testing_request_id", "is", null)');
    // A computed column name is a PostgREST 400 that only a member discovers.
    expect(lib).not.toMatch(/\.not\(\s*`/);
    expect(lib).not.toMatch(/\.not\(\s*(column|col|kind)\b/);
  });
});

describe("the member's exam thread page, as written", () => {
  const page = () => code(PAGE);

  it("reads the record with the member's own session, not the service role", () => {
    expect(page()).toContain("createSupabaseServerClient");
    expect(page()).not.toContain("createSupabaseAdminClient");
  });

  it("pins member_id as well as the id from the URL", () => {
    expect(page()).toMatch(/\.eq\("id", params\.id\)/);
    expect(page()).toMatch(/\.eq\("member_id", memberId\)/);
  });

  it("binds the header read's error instead of discarding it", () => {
    expect(page()).toMatch(/const \{ data, error \} = await supabase/);
    expect(page()).toMatch(/logAndMask\(\s*"account\/testing\/\[id\]:load"/);
  });

  it("only says the record is absent when the read SUCCEEDED and found nothing", () => {
    const text = page();
    const guard = text.indexOf("if (!headerError && !request)");
    expect(guard).toBeGreaterThan(-1);
    // The error branch has to be settled before the absent branch, or a failed
    // read tells a member with a booked exam that it does not exist.
    expect(text.indexOf("headerError")).toBeLessThan(guard);
  });

  it("reports a failed thread read separately from a failed header read", () => {
    expect(page()).toContain("loadError={thread.ok ? null : thread.error}");
  });

  it("stamps read only when the thread actually loaded", () => {
    expect(page()).toContain('thread.ok ? await markThreadRead(supabase, "member", messages) : null');
  });

  it("names the exam subject, and binds the id onto the action", () => {
    const text = page();
    expect(text).toMatch(/kind:\s*"testing_request"/);
    expect(text).not.toContain('kind: "application"');
    expect(text).toContain("postMemberTestingMessage.bind(null, params.id)");
  });

  it("renders the member's side of the thread component", () => {
    expect(page()).toContain('side="member"');
    expect(page()).not.toContain('side="admin"');
  });

  it("never formats a date outside @/lib/format", () => {
    for (const file of [PAGE, ACTION]) {
      expect(src(file)).not.toContain("toLocaleDateString");
      expect(src(file)).not.toContain("toLocaleString");
    }
    expect(page()).toContain('from "@/lib/format"');
  });

  it("is reachable: the list card links to it", () => {
    expect(code(LIST)).toContain("href={`/account/testing/${request.id}`}");
  });
});

describe("the two badges", () => {
  it("gives Exam Registration its own badge key", () => {
    const nav = code(NAV);
    expect(nav).toContain('export type PortalNavBadgeKey = "applicationThreads" | "testingThreads"');
    expect(nav).toMatch(
      /\{ label: "Exam Registration", href: "\/account\/testing", badge: "testingThreads" \}/,
    );
    // And Application Status keeps its own.
    expect(nav).toMatch(/href: "\/account\/applications", badge: "applicationThreads"/);
  });

  it("asks for two scoped counts, not one total", () => {
    const layout = code(LAYOUT);
    expect(layout).toContain('countUnreadForMember(supabase, userId, "application")');
    expect(layout).toContain('countUnreadForMember(supabase, userId, "testing_request")');
    // The unscoped call would be the bug this replaced.
    expect(layout).not.toMatch(/countUnreadForMember\(supabase, userId\)/);
  });

  it("turns each failed count into null, so the badge shows a dash and not a zero", () => {
    const layout = code(LAYOUT);
    expect(layout).toContain("applicationThreadUnread = appUnread.ok ? appUnread.count : null");
    expect(layout).toContain("testingThreadUnread = examUnread.ok ? examUnread.count : null");
    expect(layout).not.toMatch(/ThreadUnread = .*\?\?\s*0/);
  });

  it("passes both counts to BOTH sidebar mounts", () => {
    const shell = code(SHELL);
    const mounts = shell.match(
      /badges=\{\{ applicationThreads: applicationThreadUnread, testingThreads: testingThreadUnread \}\}/g,
    );
    // The fixed sidebar and the mobile drawer are two separate mounts; a prop
    // added to one only is a badge that vanishes on a phone.
    expect(mounts).toHaveLength(2);
    expect(shell).toContain("testingThreadUnread?: number | null;");
  });
});
