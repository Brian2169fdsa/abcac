import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type FakeClient, type QueryResult } from "./helpers/supabase-fake";
import {
  THREAD_EMPTY_BODY_ERROR,
  countUnreadForAdmin,
  countUnreadForMember,
  listThreadMessages,
  markThreadRead,
  postThreadMessage,
} from "@/lib/application-threads-server";
import { THREAD_BODY_MAX, type ThreadMessageRow } from "@/lib/application-threads";

/**
 * The queries behind an application thread.
 *
 * What these protect, and why each one is a real bug and not a hypothetical:
 *
 *  - supabase-js RESOLVES a failed query. `const { data } = await …` throws
 *    nothing and hands back `data: null`, and an enclosing try/catch never
 *    sees it. So a dropped error on the thread read draws an empty, reassuring
 *    panel to a member whose question is sitting unanswered. Every read here is
 *    tested in BOTH directions: a failure must not read as empty, and an empty
 *    thread must not read as a failure.
 *
 *  - An INSERT that resolves with `data: null` and `error: null` is the silent
 *    case. Without the row back there is nothing to prove the message exists,
 *    so "sent" would be a lie.
 *
 *  - A PostgREST UPDATE that matches nothing is not an error. A mark-read that
 *    stamps fewer rows than it asked for must say so, or the unread badge
 *    counts on forever with no action available to clear it.
 *
 *  - `member_id` must never be sent. Migration 076 derives it from the parent
 *    record with a trigger; a caller that supplied it could aim a message at
 *    another member's id.
 *
 * Invented ids only — no real member data.
 */

const APP = "aaaaaaaa-0000-4000-8000-000000000001";
const EXAM = "bbbbbbbb-0000-4000-8000-000000000002";
const MEMBER = "cccccccc-0000-4000-8000-000000000003";
const ADMIN = "dddddddd-0000-4000-8000-000000000004";

let fake: FakeClient;

function client(resultFor: (table: string, op: string) => QueryResult) {
  fake = makeClient({ id: MEMBER }, resultFor as never);
  return fake.client as never;
}

function row(overrides: Partial<ThreadMessageRow> = {}): ThreadMessageRow {
  return {
    id: "r1",
    application_id: APP,
    testing_request_id: null,
    member_id: MEMBER,
    author_id: MEMBER,
    author_name: "Test Member",
    author_role: "member",
    body: "A question about my packet.",
    read_by_member_at: null,
    read_by_admin_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("reading a thread", () => {
  it("returns the messages it was given", async () => {
    const sb = client(() => ({ data: [row(), row({ id: "r2" })], error: null }));
    const result = await listThreadMessages(sb, { kind: "application", id: APP });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.messages).toHaveLength(2);
  });

  it("says an empty thread is empty, not broken", async () => {
    const sb = client(() => ({ data: [], error: null }));
    const result = await listThreadMessages(sb, { kind: "application", id: APP });
    expect(result).toEqual({ ok: true, messages: [], unreadable: [] });
  });

  it("does NOT read a failed query as an empty thread", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const sb = client(() => ({ data: null, error: { message: "boom", code: "42501" } }));
    const result = await listThreadMessages(sb, { kind: "application", id: APP });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/could not load/i);
      // The database's own words never reach the member (CLAUDE.md).
      expect(result.error).not.toMatch(/boom|42501/);
    }
    warn.mockRestore();
  });

  it("filters an application thread on application_id", async () => {
    const sb = client(() => ({ data: [], error: null }));
    await listThreadMessages(sb, { kind: "application", id: APP });
    const [call] = fake.callsFor("application_messages", "select");
    expect(call.filters).toEqual([{ col: "application_id", val: APP }]);
  });

  it("filters an exam registration thread on testing_request_id", async () => {
    const sb = client(() => ({ data: [], error: null }));
    await listThreadMessages(sb, { kind: "testing_request", id: EXAM });
    const [call] = fake.callsFor("application_messages", "select");
    expect(call.filters).toEqual([{ col: "testing_request_id", val: EXAM }]);
  });
});

describe("posting a message", () => {
  it("never sends member_id — migration 076 derives it from the parent record", async () => {
    const sb = client(() => ({ data: row(), error: null }));
    await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      authorName: "Test Member",
      body: "Hello",
    });
    const [call] = fake.callsFor("application_messages", "insert");
    const payload = call.payload as Record<string, unknown>;
    expect(Object.keys(payload)).not.toContain("member_id");
  });

  it("writes the role the CALLER decided, not one from the body", async () => {
    const sb = client(() => ({ data: row({ author_role: "admin" }), error: null }));
    await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: ADMIN,
      authorRole: "admin",
      authorName: "ABCAC Staff",
      body: "We have your packet.",
    });
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(payload.author_role).toBe("admin");
    expect(payload.author_id).toBe(ADMIN);
    // The author has read their own message, so it is stamped on their side and
    // left unstamped on the other — otherwise an admin reply would arrive
    // already marked read for the member who has not seen it.
    expect(payload.read_by_admin_at).toBeTypeOf("string");
    expect(payload.read_by_member_at).toBeUndefined();
  });

  it("stamps the member's own side when the member posts", async () => {
    const sb = client(() => ({ data: row(), error: null }));
    await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      body: "A question.",
    });
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(payload.read_by_member_at).toBeTypeOf("string");
    expect(payload.read_by_admin_at).toBeUndefined();
  });

  it("sends both subject columns, the unused one as null", async () => {
    const sb = client(() => ({ data: row(), error: null }));
    await postThreadMessage(sb, {
      subject: { kind: "testing_request", id: EXAM },
      authorId: MEMBER,
      authorRole: "member",
      body: "A question.",
    });
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(payload.testing_request_id).toBe(EXAM);
    expect(payload.application_id).toBeNull();
  });

  it("refuses an empty body without touching the database", async () => {
    const sb = client(() => ({ data: row(), error: null }));
    const result = await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      body: "   \n ",
    });
    expect(result).toEqual({ ok: false, error: THREAD_EMPTY_BODY_ERROR });
    expect(fake.callsFor("application_messages")).toHaveLength(0);
  });

  it("cuts an over-long body rather than letting the CHECK reject it", async () => {
    const sb = client(() => ({ data: row(), error: null }));
    await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      body: "z".repeat(THREAD_BODY_MAX + 10),
    });
    const payload = fake.callsFor("application_messages", "insert")[0].payload as Record<string, unknown>;
    expect(String(payload.body)).toHaveLength(THREAD_BODY_MAX);
  });

  it("does NOT report success when the insert came back with no row", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    // The silent case: no error, no row. Without the row there is nothing to
    // prove the message exists, so "Sent." would be a lie.
    const sb = client(() => ({ data: null, error: null }));
    const result = await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      body: "A question.",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/could not send/i);
    warn.mockRestore();
  });

  it("reports a failed insert in words the member may read", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const sb = client(() => ({ data: null, error: { message: "violates row-level security", code: "42501" } }));
    const result = await postThreadMessage(sb, {
      subject: { kind: "application", id: APP },
      authorId: MEMBER,
      authorRole: "member",
      body: "A question.",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toMatch(/row-level|42501/);
    warn.mockRestore();
  });
});

describe("marking a thread read", () => {
  const thread: ThreadMessageRow[] = [
    row({ id: "own", author_role: "member" }),
    row({ id: "reply", author_role: "admin", author_name: "ABCAC Staff" }),
    row({ id: "note", author_role: "system", author_id: null, author_name: null }),
    row({ id: "seen", author_role: "admin", read_by_member_at: "2026-12-02T00:00:00.000Z" }),
  ];

  it("issues no UPDATE when there is nothing unread for this side", async () => {
    const sb = client(() => ({ data: [], error: null }));
    const result = await markThreadRead(sb, "member", [thread[0], thread[3]]);
    expect(result).toEqual({ attempted: 0, stamped: 0, error: null });
    expect(fake.callsFor("application_messages", "update")).toHaveLength(0);
  });

  it("stamps exactly the rows unread for the member, and nothing else", async () => {
    const sb = client(() => ({ data: [{ id: "reply" }, { id: "note" }], error: null }));
    const result = await markThreadRead(sb, "member", thread);
    expect(result).toEqual({ attempted: 2, stamped: 2, error: null });
    const [call] = fake.callsFor("application_messages", "update");
    expect(call.filters).toEqual([{ col: "id", val: ["reply", "note"] }]);
    expect(Object.keys(call.payload as object)).toEqual(["read_by_member_at"]);
  });

  it("stamps only the member's own messages for the admin side", async () => {
    const sb = client(() => ({ data: [{ id: "own" }], error: null }));
    const result = await markThreadRead(sb, "admin", thread);
    expect(result.attempted).toBe(1);
    const [call] = fake.callsFor("application_messages", "update");
    expect(call.filters).toEqual([{ col: "id", val: ["own"] }]);
    expect(Object.keys(call.payload as object)).toEqual(["read_by_admin_at"]);
  });

  it("says so when it stamped fewer rows than it asked for, with no error at all", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    // The silent case: PostgREST reports no error for an UPDATE that matched
    // less than everything asked for.
    const sb = client(() => ({ data: [{ id: "reply" }], error: null }));
    const result = await markThreadRead(sb, "member", thread);
    expect(result.attempted).toBe(2);
    expect(result.stamped).toBe(1);
    expect(result.error).toMatch(/could not be marked as read/i);
    warn.mockRestore();
  });

  it("says so when the UPDATE failed outright", async () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const sb = client(() => ({ data: null, error: { message: "boom" } }));
    const result = await markThreadRead(sb, "member", thread);
    expect(result.stamped).toBe(0);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toMatch(/boom/);
    warn.mockRestore();
  });
});

/**
 * `callsFor(...).filters` flattens every filter method to `{ col, val }`, so a
 * test reading it cannot tell `.eq` from `.neq`. For the badge counts that
 * distinction IS the behaviour — `author_role = 'member'` and
 * `author_role <> 'member'` are opposite questions, and a test blind to the
 * difference would pass with the two counts inverted. `filtersFor(table,
 * method)` keeps the method, so these two use it.
 */
describe("the unread badges", () => {
  it("counts the member's unread with the same rule the in-memory counter uses", async () => {
    const sb = client(() => ({ data: null, error: null, count: 3 }));
    const result = await countUnreadForMember(sb, MEMBER);
    expect(result).toEqual({ ok: true, count: 3, unreadable: [] });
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
  });

  it("counts only member questions for ABCAC's badge", async () => {
    const sb = client(() => ({ data: null, error: null, count: 7 }));
    const result = await countUnreadForAdmin(sb);
    expect(result).toEqual({ ok: true, count: 7, unreadable: [] });
    // EQ this time: an admin reply is not work waiting on the administrator.
    expect(fake.filtersFor("application_messages", "eq").map((f) => [f.col, f.val])).toEqual([
      ["author_role", "member"],
    ]);
    expect(fake.filtersFor("application_messages", "neq")).toEqual([]);
    expect(fake.filtersFor("application_messages", "is").map((f) => [f.col, f.val])).toEqual([
      ["read_by_admin_at", null],
    ]);
  });

  it("reads a null count as zero, and a failure as a failure", async () => {
    const ok = client(() => ({ data: null, error: null }));
    expect(await countUnreadForAdmin(ok)).toEqual({ ok: true, count: 0, unreadable: [] });

    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = client(() => ({ data: null, error: { message: "boom" } }));
    const result = await countUnreadForMember(broken, MEMBER);
    // Zero and "we could not count" are different answers, and a badge must
    // not show a confident 0 for the second one.
    expect(result.ok).toBe(false);
    warn.mockRestore();
  });
});
