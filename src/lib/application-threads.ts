/**
 * Application message threads — the pure half.
 *
 * WHAT THIS IS FOR
 *   A member can ask ABCAC a question about ONE application, or about ONE exam
 *   registration, and read the answer in the portal. The administrator sees the
 *   same thread beside the record it is about. Migration 076 stores it in
 *   `public.application_messages`; this file holds everything about that table
 *   that is a decision rather than a query, so the rules are testable without a
 *   database and the server half cannot quietly disagree with the UI.
 *
 * WHY A `subject` TYPE AND NOT TWO FUNCTIONS EVERYWHERE
 *   076 gives the table two nullable foreign keys — `application_id` and
 *   `testing_request_id` — with a CHECK that exactly one is set. A polymorphic
 *   pair of columns could not be a foreign key, so the two-column shape is the
 *   price of having the database enforce that a message hangs off a record that
 *   really exists. `ThreadSubject` is that XOR expressed once: every caller
 *   names the subject, and `subjectColumns` is the only place that turns it
 *   back into columns.
 *
 * WHAT IS DELIBERATELY NOT HERE
 *   No Supabase client, no `next/*` import, nothing async. This file is loaded
 *   by a client component and by server code alike.
 */

/**
 * The table migration 076 creates, by name.
 *
 * Every query below still writes `.from("application_messages")` as a LITERAL,
 * for the reason the select list is spelled out: a table name no static check
 * can resolve is a PostgREST 404 only a member discovers. This constant is NOT
 * a replacement for those literals — it is the name a read failure REPORTS, so
 * the `unreadable` list a caller inspects and the table it is about cannot
 * drift apart. tests/thread-unreadable-truth.test.ts pins the two together.
 */
export const APPLICATION_MESSAGES_TABLE = "application_messages";

/** The record a thread hangs off. Exactly one, which is 076's own CHECK. */
export type ThreadSubject =
  | { kind: "application"; id: string }
  | { kind: "testing_request"; id: string };

/** Who wrote a message. 076 CHECKs this list, so it is closed. */
export type ThreadAuthorRole = "member" | "admin" | "system";

/** The roles a person is ever allowed to write as. `system` is ours alone. */
export type WritableThreadRole = Extract<ThreadAuthorRole, "member" | "admin">;

export interface ThreadMessageRow {
  id: string;
  application_id: string | null;
  testing_request_id: string | null;
  member_id: string;
  author_id: string | null;
  author_name: string | null;
  author_role: ThreadAuthorRole;
  body: string;
  read_by_member_at: string | null;
  read_by_admin_at: string | null;
  created_at: string | null;
}

/**
 * The columns every read asks for, by name.
 *
 * Spelled out rather than `*` for the reason the rest of the repo does it: a
 * later migration that adds a column must not silently widen what is sent to a
 * browser, and a column this code needs that is NOT there yet fails loudly
 * (PostgREST 42703) instead of arriving as `undefined`.
 */
export const APPLICATION_MESSAGE_SELECT =
  "id,application_id,testing_request_id,member_id,author_id,author_name,author_role,body,read_by_member_at,read_by_admin_at,created_at";

/** 076: `length(btrim(body)) BETWEEN 1 AND 8000`. */
export const THREAD_BODY_MAX = 8000;

/** How many messages one thread read returns. A thread longer than this is unheard of. */
export const THREAD_PAGE_LIMIT = 500;

export const THREAD_AUTHOR_ROLES: readonly ThreadAuthorRole[] = ["member", "admin", "system"];

export function isThreadAuthorRole(value: unknown): value is ThreadAuthorRole {
  return typeof value === "string" && (THREAD_AUTHOR_ROLES as readonly string[]).includes(value);
}

/** The insert payload's two subject columns: the one that applies, and an explicit null. */
export function subjectInsertColumns(subject: ThreadSubject): {
  application_id: string | null;
  testing_request_id: string | null;
} {
  return {
    application_id: subject.kind === "application" ? subject.id : null,
    testing_request_id: subject.kind === "testing_request" ? subject.id : null,
  };
}

/** The subject a stored row belongs to, or null for a row that satisfies neither branch. */
export function subjectOf(row: Pick<ThreadMessageRow, "application_id" | "testing_request_id">): ThreadSubject | null {
  if (row.application_id && !row.testing_request_id) return { kind: "application", id: row.application_id };
  if (row.testing_request_id && !row.application_id) return { kind: "testing_request", id: row.testing_request_id };
  return null;
}

/**
 * Fit a body inside 076's CHECK, or "" for "there is nothing to post".
 *
 * Trimmed first because the CHECK measures `btrim(body)`: a body of spaces
 * would pass a naive length test and then be rejected by Postgres, which reads
 * to the member as "sending is broken" rather than "you typed nothing".
 */
export function clampThreadBody(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "";
  return trimmed.length > THREAD_BODY_MAX ? trimmed.slice(0, THREAD_BODY_MAX) : trimmed;
}

/**
 * How many messages in this thread the MEMBER has not seen.
 *
 * Their own messages never count — a member does not have unread mail from
 * themselves — and neither does anything already stamped read. `system` rows
 * do count: they are ABCAC telling them something.
 */
export function unreadForMember(rows: readonly Pick<ThreadMessageRow, "author_role" | "read_by_member_at">[]): number {
  return rows.filter((row) => row.author_role !== "member" && !row.read_by_member_at).length;
}

/**
 * How many messages in this thread ABCAC has not seen.
 *
 * Only the member's own messages: an admin reply and a system note are not
 * work waiting on the administrator, and counting them would make the admin
 * badge rise every time the administrator answered something.
 */
export function unreadForAdmin(rows: readonly Pick<ThreadMessageRow, "author_role" | "read_by_admin_at">[]): number {
  return rows.filter((row) => row.author_role === "member" && !row.read_by_admin_at).length;
}

/** The side of the conversation a viewer is on. Decides which stamp is theirs. */
export type ThreadSide = "member" | "admin";

/**
 * The ids this viewer's "mark read" should stamp: the messages that count as
 * unread FOR THEM. Returning ids rather than issuing a blanket update is what
 * lets the write be scoped and its row count checked.
 */
export function unreadIdsFor(side: ThreadSide, rows: readonly ThreadMessageRow[]): string[] {
  return rows
    .filter((row) =>
      side === "member"
        ? row.author_role !== "member" && !row.read_by_member_at
        : row.author_role === "member" && !row.read_by_admin_at,
    )
    .map((row) => row.id);
}

/** How a message is attributed on screen. Never an id, never an empty byline. */
export function authorLabel(row: Pick<ThreadMessageRow, "author_role" | "author_name">): string {
  if (row.author_role === "system") return "ABCAC";
  const name = (row.author_name ?? "").trim();
  if (name) return name;
  return row.author_role === "admin" ? "ABCAC staff" : "You";
}
