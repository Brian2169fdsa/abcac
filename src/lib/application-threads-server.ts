/**
 * Application message threads — the queries.
 *
 * WHY EVERY FUNCTION TAKES `sb`
 *   The caller decides whose rights the query runs with. A member page passes
 *   the cookie-scoped client, so migration 076's RLS is the real gate: the
 *   SELECT policy tests ownership through the PARENT record, so a member reads
 *   only threads on their own application or exam registration, and the INSERT
 *   policy refuses `author_role = 'admin'` from anyone who is not staff.
 *   Nothing in here builds a client, and in particular nothing in here reaches
 *   for the service role, which would bypass all of that.
 *
 * WHY THE RESULTS ARE DISCRIMINATED
 *   supabase-js RESOLVES a failed query: `const { data } = await …` throws
 *   nothing and hands back `data: null`. Every read in this file therefore
 *   binds `error` and returns `{ ok: false, error }` where `error` is already a
 *   sentence a member may read; the database's own words go to the server log
 *   through `logAndMask` and no further. An empty thread and an unreadable one
 *   are different answers, and a caller cannot confuse them.
 *
 *   Each read result also carries `unreadable: string[]` — the tables whose
 *   read did not answer, ALWAYS present and `[]` when they all did. See
 *   `ThreadReadReport`: it is never optional, because a field a caller can
 *   forget to read defaults to "probably fine".
 *
 * WHY A WRITE ASKS FOR ITS ROW BACK
 *   A PostgREST UPDATE that matches nothing is not an error. So `markThreadRead`
 *   asks which ids it actually stamped and says plainly when it stamped fewer
 *   than it set out to, rather than letting a badge count on forever with no
 *   action available to clear it. `postThreadMessage` takes the inserted row as
 *   its only proof the message exists.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logAndMask } from "@/lib/member-safe-error";
import {
  APPLICATION_MESSAGE_SELECT,
  APPLICATION_MESSAGES_TABLE,
  clampThreadBody,
  subjectInsertColumns,
  THREAD_PAGE_LIMIT,
  unreadIdsFor,
  type ThreadMessageRow,
  type ThreadSide,
  type ThreadSubject,
  type WritableThreadRole,
} from "@/lib/application-threads";

// ─────────────────────────────────────────────────────────────────────────────
// Copy shown when a query fails. Never the database's own words (CLAUDE.md).
// ─────────────────────────────────────────────────────────────────────────────

export const THREAD_LOAD_ERROR =
  "We could not load the messages on this application just now. Refresh this page in a moment — nothing you sent has been lost.";
export const THREAD_POST_ERROR =
  "We could not send that message just now. Your text is still on this page — please try again.";
export const THREAD_READ_STAMP_ERROR =
  "Some of these messages could not be marked as read, so the unread count above may still include them.";
export const THREAD_EMPTY_BODY_ERROR = "Write your message first.";

/**
 * What a STAFF screen reads when the thread could not be fetched.
 *
 * THREAD_LOAD_ERROR above is written for the member, and says "nothing you
 * sent has been lost" — a sentence that makes no sense to the administrator,
 * who sent nothing and is looking at what somebody else asked. Worse, it tells
 * staff to refresh, which is the wrong instruction for the failure this repo
 * expects first: migration 076 is unapplied, so refreshing never helps.
 *
 * The shape is ADMIN_LOAD_ERROR's (src/lib/admin-action-error.ts): say that
 * the screen is showing nothing rather than everything, say in so many words
 * that this is NOT a claim about the record, and point at the log. A console
 * that quietly shows an empty thread on a record a member is waiting on is the
 * failure this sentence exists to prevent.
 */
export const THREAD_LOAD_ERROR_STAFF =
  "The messages on this record could not be read just now, so this panel is showing nothing rather than "
  + "everything. This is not a statement that the member has asked nothing — reload the page before acting "
  + "on it, and see the server log for the detail.";

/**
 * The tables whose read did not answer.
 *
 * ALWAYS PRESENT, and `[]` when every read answered. Never optional: an
 * optional field is one a caller can forget to look at, and the default
 * reading of a missing field is "probably fine" — which is the exact mistake
 * this whole file exists to stop. `ok` already discriminates, and this is the
 * machine-readable half of the same answer: a caller that wants to know WHICH
 * read failed, or to log it, does not have to parse a sentence written for a
 * person. The admin detail pages branch on it rather than on `ok`, so it is
 * load-bearing and not decoration.
 */
export type ThreadReadReport = { unreadable: string[] };

export type ListThreadResult = ThreadReadReport &
  ({ ok: true; messages: ThreadMessageRow[] } | { ok: false; error: string });

export type PostThreadResult =
  | { ok: true; message: ThreadMessageRow }
  | { ok: false; error: string };

/**
 * `stamped` is how many rows the UPDATE actually changed, and `attempted` how
 * many it asked for. `error` is set when they differ — including when they
 * differ with no database error at all, which is the silent case.
 */
export type MarkReadResult = {
  attempted: number;
  stamped: number;
  error: string | null;
};

export type UnreadCountResult = ThreadReadReport &
  ({ ok: true; count: number } | { ok: false; error: string });

// ─────────────────────────────────────────────────────────────────────────────
// Read
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One subject's whole thread, oldest first.
 *
 * Oldest first because it is read as a conversation, not a mailbox. The limit
 * is a ceiling, not a page: a thread that reaches it would be remarkable, and
 * silently dropping the newest message of a long one is worse than the read
 * being large.
 */
export async function listThreadMessages(
  sb: SupabaseClient,
  subject: ThreadSubject,
): Promise<ListThreadResult> {
  // Both column names are LITERALS, chosen by a branch rather than computed
  // from the subject. The same rule as the write below: a filter column no
  // static check can resolve is a PostgREST 400 that only a member discovers.
  const rows = sb.from("application_messages").select(APPLICATION_MESSAGE_SELECT);
  const scoped =
    subject.kind === "application"
      ? rows.eq("application_id", subject.id)
      : rows.eq("testing_request_id", subject.id);

  const { data, error } = await scoped
    .order("created_at", { ascending: true })
    .limit(THREAD_PAGE_LIMIT);

  if (error) {
    return {
      ok: false,
      error: logAndMask("application-threads:list", error, THREAD_LOAD_ERROR),
      unreadable: [APPLICATION_MESSAGES_TABLE],
    };
  }
  return { ok: true, messages: (data ?? []) as unknown as ThreadMessageRow[], unreadable: [] };
}

/**
 * How many messages are waiting on this member. For the portal's unread badge.
 *
 * A head count rather than reading the rows: the badge needs a number, and
 * pulling every message body to count them would be the expensive way to get
 * it. `author_role=neq.member` is the same rule `unreadForMember` applies in
 * memory — the two are cross-checked in the tests so they cannot drift.
 *
 * WHY THE OPTIONAL `kind`. Omitted, this counts every thread the member has,
 * which is the right number for one badge over everything. The portal does not
 * have one such place: an application thread is reached from Application
 * Status and an exam thread from Exam Registration, so a single total would put
 * a count on a page that cannot clear it — the member would open Application
 * Status, find nothing unread, and the badge would stay. Passing a kind narrows
 * the count to the threads that page actually owns. The filter is on the
 * subject COLUMN rather than on a kind value, because 076 stores the subject as
 * two nullable foreign keys with a CHECK that exactly one is set, so the two
 * `is not null` filters partition the member's rows exactly.
 */
export async function countUnreadForMember(
  sb: SupabaseClient,
  memberId: string,
  kind?: ThreadSubject["kind"],
): Promise<UnreadCountResult> {
  const base = sb
    .from("application_messages")
    .select("id", { count: "exact", head: true })
    .eq("member_id", memberId)
    .neq("author_role", "member")
    .is("read_by_member_at", null);

  // Both column names are LITERALS, chosen by a branch rather than computed,
  // for the reason `listThreadMessages` gives above. Reassignment rather than a
  // conditional expression: the three-way expression made tsc give up on the
  // builder's type (TS2589, "excessively deep"), and one variable keeps the
  // chain a single type without a cast.
  let scoped = base;
  if (kind === "application") scoped = scoped.not("application_id", "is", null);
  else if (kind === "testing_request") scoped = scoped.not("testing_request_id", "is", null);

  const { count, error } = await scoped;

  if (error) {
    return {
      ok: false,
      error: logAndMask("application-threads:unread-member", error, THREAD_LOAD_ERROR),
      unreadable: [APPLICATION_MESSAGES_TABLE],
    };
  }
  return { ok: true, count: count ?? 0, unreadable: [] };
}

/**
 * How many member questions ABCAC has not read, across every thread. For the
 * admin console's badge. RLS decides the scope — staff see all of them.
 */
export async function countUnreadForAdmin(sb: SupabaseClient): Promise<UnreadCountResult> {
  const { count, error } = await sb
    .from("application_messages")
    .select("id", { count: "exact", head: true })
    .eq("author_role", "member")
    .is("read_by_admin_at", null);

  if (error) {
    return {
      ok: false,
      error: logAndMask("application-threads:unread-admin", error, THREAD_LOAD_ERROR),
      unreadable: [APPLICATION_MESSAGES_TABLE],
    };
  }
  return { ok: true, count: count ?? 0, unreadable: [] };
}

// ─────────────────────────────────────────────────────────────────────────────
// Write
// ─────────────────────────────────────────────────────────────────────────────

export interface PostThreadInput {
  subject: ThreadSubject;
  /** The signed-in account. Stamped as `author_id`; 076's policy checks it. */
  authorId: string;
  /**
   * Decided by the CALLER from the session's role, never taken from a form
   * field: 'admin' is ABCAC's answer and a member must not be able to write
   * one. 076's INSERT policy refuses it too; this is the first of the two.
   */
  authorRole: WritableThreadRole;
  authorName?: string | null;
  body: string;
}

/**
 * Add one message to a thread.
 *
 * `member_id` is NOT sent. 076 derives it with a trigger that reads the parent
 * record, and raises rather than writing a null — so a caller cannot post a
 * message onto someone else's member id, and the column cannot drift from the
 * record the message is about.
 *
 * `.select().single()` is the proof: without the row back, there is nothing to
 * tell the person their message exists, and an insert that resolved with
 * `data: null` would otherwise read as success.
 */
export async function postThreadMessage(
  sb: SupabaseClient,
  { subject, authorId, authorRole, authorName, body }: PostThreadInput,
): Promise<PostThreadResult> {
  const text = clampThreadBody(body);
  if (!text) return { ok: false, error: THREAD_EMPTY_BODY_ERROR };

  const { data, error } = await sb
    .from("application_messages")
    .insert({
      ...subjectInsertColumns(subject),
      author_id: authorId,
      author_name: authorName ?? null,
      author_role: authorRole,
      body: text,
      // The author has by definition read their own message. Stamping it here
      // keeps it out of their own unread count without a second statement.
      ...(authorRole === "member"
        ? { read_by_member_at: new Date().toISOString() }
        : { read_by_admin_at: new Date().toISOString() }),
    })
    .select(APPLICATION_MESSAGE_SELECT)
    .single();

  if (error || !data) {
    return { ok: false, error: logAndMask("application-threads:post", error, THREAD_POST_ERROR) };
  }
  return { ok: true, message: data as unknown as ThreadMessageRow };
}

/**
 * Stamp this viewer's side of every message that was unread for them.
 *
 * Nothing to stamp is not a failure, and says so: `{ attempted: 0, stamped: 0,
 * error: null }`. 076's own immutability trigger allows exactly these two
 * columns to change, so this is the only UPDATE this table takes.
 */
export async function markThreadRead(
  sb: SupabaseClient,
  side: ThreadSide,
  rows: readonly ThreadMessageRow[],
): Promise<MarkReadResult> {
  const ids = unreadIdsFor(side, rows);
  if (ids.length === 0) return { attempted: 0, stamped: 0, error: null };

  // The column is written as a LITERAL on each branch, not computed from
  // `side`. A computed key reads to the schema audit (tests/admin-query-schema)
  // as a column name it cannot resolve — and a column name no test can resolve
  // is a PostgREST 400 nobody notices until a member hits it.
  const stampedAt = new Date().toISOString();
  const patch =
    side === "member" ? { read_by_member_at: stampedAt } : { read_by_admin_at: stampedAt };

  const { data, error } = await sb
    .from("application_messages")
    .update(patch)
    .in("id", ids)
    .select("id");

  const stamped = ((data as { id: string }[] | null) ?? []).length;
  if (error || stamped < ids.length) {
    return {
      attempted: ids.length,
      stamped,
      error: logAndMask(
        `application-threads:mark-read:${side}`,
        error ?? `update stamped ${stamped} of ${ids.length} rows`,
        THREAD_READ_STAMP_ERROR,
      ),
    };
  }
  return { attempted: ids.length, stamped, error: null };
}
