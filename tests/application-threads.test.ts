import { describe, it, expect } from "vitest";
import {
  APPLICATION_MESSAGE_SELECT,
  THREAD_AUTHOR_ROLES,
  THREAD_BODY_MAX,
  authorLabel,
  clampThreadBody,
  isThreadAuthorRole,
  subjectInsertColumns,
  subjectOf,
  unreadForAdmin,
  unreadForMember,
  unreadIdsFor,
  type ThreadMessageRow,
} from "@/lib/application-threads";

/**
 * The rules of an application thread, with no database in sight.
 *
 * The unread counters are tested against an INDEPENDENT fixture table rather
 * than by enumerating whatever the source enumerates: a test that walks the
 * same list the function walks still passes when that list is narrowed. Each
 * row below states what each side should see, the expected totals are pinned as
 * literals, and the table's own length is asserted so a row cannot be deleted
 * to make a failure go away.
 */

/** Invented ids only. No real member data anywhere in this file. */
const APP = "aaaaaaaa-0000-4000-8000-000000000001";
const EXAM = "bbbbbbbb-0000-4000-8000-000000000002";
const MEMBER = "cccccccc-0000-4000-8000-000000000003";

function row(overrides: Partial<ThreadMessageRow> = {}): ThreadMessageRow {
  return {
    id: "11111111-0000-4000-8000-000000000001",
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

/**
 * The cross-check table. `member` / `admin` say whether THAT side should count
 * this row as unread. Written out by hand from what each side is owed, not
 * derived from the functions under test.
 */
const CASES: ReadonlyArray<{
  what: string;
  row: ThreadMessageRow;
  member: boolean;
  admin: boolean;
}> = [
  {
    what: "a member question nobody has read",
    row: row({ id: "r1", author_role: "member", read_by_member_at: null, read_by_admin_at: null }),
    // Not unread for the member: it is their own message.
    member: false,
    admin: true,
  },
  {
    what: "a member question ABCAC has read",
    row: row({ id: "r2", author_role: "member", read_by_admin_at: "2026-12-02T00:00:00.000Z" }),
    member: false,
    admin: false,
  },
  {
    what: "an admin reply the member has not read",
    row: row({ id: "r3", author_role: "admin", author_name: "ABCAC Staff", read_by_member_at: null }),
    member: true,
    admin: false,
  },
  {
    what: "an admin reply the member has read",
    row: row({
      id: "r4",
      author_role: "admin",
      read_by_member_at: "2026-12-02T00:00:00.000Z",
    }),
    member: false,
    admin: false,
  },
  {
    what: "a system note the member has not read",
    row: row({ id: "r5", author_role: "system", author_id: null, author_name: null }),
    // A system note IS ABCAC telling them something, so it counts for them...
    member: true,
    // ...and is never work waiting on the administrator.
    admin: false,
  },
  {
    what: "an admin reply ABCAC itself has not stamped",
    row: row({ id: "r6", author_role: "admin", read_by_admin_at: null, read_by_member_at: null }),
    member: true,
    // The administrator's own reply must never raise the administrator's badge.
    admin: false,
  },
];

const ALL = CASES.map((c) => c.row);

describe("the fixture table itself", () => {
  it("still has every case", () => {
    // A pinned length: narrowing the table is how a counter test goes vacuous.
    expect(CASES).toHaveLength(6);
    expect(new Set(ALL.map((r) => r.id)).size).toBe(6);
  });
});

describe("unread, counted from the independent table", () => {
  it("agrees with the table row by row, for the member", () => {
    for (const c of CASES) {
      expect(unreadForMember([c.row]), `member / ${c.what}`).toBe(c.member ? 1 : 0);
    }
  });

  it("agrees with the table row by row, for ABCAC", () => {
    for (const c of CASES) {
      expect(unreadForAdmin([c.row]), `admin / ${c.what}`).toBe(c.admin ? 1 : 0);
    }
  });

  it("totals the whole table to the pinned numbers", () => {
    // Literals, not CASES.filter(...): a derived expectation moves with a bug.
    expect(unreadForMember(ALL)).toBe(3);
    expect(unreadForAdmin(ALL)).toBe(1);
  });

  it("counts nothing in an empty thread", () => {
    expect(unreadForMember([])).toBe(0);
    expect(unreadForAdmin([])).toBe(0);
  });

  it("names the same rows it counted, for each side", () => {
    expect(unreadIdsFor("member", ALL).sort()).toEqual(["r3", "r5", "r6"]);
    expect(unreadIdsFor("admin", ALL)).toEqual(["r1"]);
    // The two must agree with the counters — one of the two drifting is the bug
    // this cross-check exists to catch.
    expect(unreadIdsFor("member", ALL)).toHaveLength(unreadForMember(ALL));
    expect(unreadIdsFor("admin", ALL)).toHaveLength(unreadForAdmin(ALL));
  });
});

describe("a thread hangs off exactly one record", () => {
  it("sends the other subject column as an explicit null, never omitted", () => {
    // Migration 076 CHECKs that exactly one is set. Omitting the other would
    // rely on the column default; sending null says what we mean.
    const application = subjectInsertColumns({ kind: "application", id: APP });
    expect(application).toEqual({ application_id: APP, testing_request_id: null });
    expect(Object.keys(application).sort()).toEqual(["application_id", "testing_request_id"]);

    const exam = subjectInsertColumns({ kind: "testing_request", id: EXAM });
    expect(exam).toEqual({ application_id: null, testing_request_id: EXAM });
  });

  it("reads a stored row back to the subject it belongs to", () => {
    expect(subjectOf({ application_id: APP, testing_request_id: null })).toEqual({
      kind: "application",
      id: APP,
    });
    expect(subjectOf({ application_id: null, testing_request_id: EXAM })).toEqual({
      kind: "testing_request",
      id: EXAM,
    });
  });

  it("refuses to guess a subject for a row that satisfies neither branch", () => {
    expect(subjectOf({ application_id: null, testing_request_id: null })).toBeNull();
    // Both set cannot happen through the CHECK, and if it ever did we must not
    // silently pick one.
    expect(subjectOf({ application_id: APP, testing_request_id: EXAM })).toBeNull();
  });

  it("round-trips every subject through insert columns and back", () => {
    for (const subject of [
      { kind: "application", id: APP } as const,
      { kind: "testing_request", id: EXAM } as const,
    ]) {
      expect(subjectOf(subjectInsertColumns(subject))).toEqual(subject);
    }
  });
});

describe("a body that Postgres will accept", () => {
  it("keeps ordinary text as typed", () => {
    expect(clampThreadBody("  Where is my certificate?  ")).toBe("Where is my certificate?");
  });

  it("reads whitespace-only as nothing to post", () => {
    // 076 measures length(btrim(body)), so spaces would pass a naive length
    // test and then be REJECTED by the database — which reads to the member as
    // "sending is broken" rather than "you typed nothing".
    expect(clampThreadBody("   \n\t ")).toBe("");
    expect(clampThreadBody("")).toBe("");
    expect(clampThreadBody(undefined)).toBe("");
    expect(clampThreadBody(null)).toBe("");
    expect(clampThreadBody(42)).toBe("");
  });

  it("cuts an over-long body to the CHECK's ceiling instead of failing the insert", () => {
    const long = "x".repeat(THREAD_BODY_MAX + 500);
    expect(clampThreadBody(long)).toHaveLength(THREAD_BODY_MAX);
    expect(THREAD_BODY_MAX).toBe(8000);
  });

  it("keeps a body of exactly the ceiling", () => {
    expect(clampThreadBody("y".repeat(THREAD_BODY_MAX))).toHaveLength(THREAD_BODY_MAX);
  });
});

describe("author roles", () => {
  it("accepts the three the migration CHECKs and nothing else", () => {
    expect([...THREAD_AUTHOR_ROLES]).toEqual(["member", "admin", "system"]);
    for (const role of THREAD_AUTHOR_ROLES) expect(isThreadAuthorRole(role)).toBe(true);
    for (const other of ["owner", "requester", "staff", "Member", "", null, undefined, 1]) {
      expect(isThreadAuthorRole(other), String(other)).toBe(false);
    }
  });

  it("never prints a uuid or an empty byline", () => {
    expect(authorLabel({ author_role: "member", author_name: "Test Member" })).toBe("Test Member");
    expect(authorLabel({ author_role: "member", author_name: null })).toBe("You");
    expect(authorLabel({ author_role: "member", author_name: "   " })).toBe("You");
    expect(authorLabel({ author_role: "admin", author_name: null })).toBe("ABCAC staff");
    // A system note is ABCAC itself, whatever name happens to be on the row.
    expect(authorLabel({ author_role: "system", author_name: "Test Member" })).toBe("ABCAC");
  });
});

describe("the select list", () => {
  it("names every column the UI reads, so a missing one fails loudly", () => {
    const columns = APPLICATION_MESSAGE_SELECT.split(",");
    for (const needed of [
      "id",
      "application_id",
      "testing_request_id",
      "member_id",
      "author_id",
      "author_name",
      "author_role",
      "body",
      "read_by_member_at",
      "read_by_admin_at",
      "created_at",
    ]) {
      expect(columns, needed).toContain(needed);
    }
    expect(columns).toHaveLength(11);
    expect(APPLICATION_MESSAGE_SELECT).not.toContain("*");
  });
});
