/**
 * Change requests — the one data layer.
 *
 * WHY THIS FILE EXISTS AT ALL
 *   Three callers need the same five operations: the pop-out's API routes, the
 *   admin triage console (server components + server actions), and anything we
 *   add later. If each wrote its own query, the three would disagree about
 *   which columns come back, how a failure reads to the person on the screen,
 *   and whether a thread is inserted in order. So the queries live here once
 *   and every caller hands in its own Supabase client.
 *
 * WHY EVERY FUNCTION TAKES `sb`
 *   The caller decides whose rights the query runs with. The routes pass the
 *   cookie-scoped client so RLS (migration 073) is the real gate: a requester
 *   sees their own rows, staff read everything, only an admin may UPDATE. A
 *   service-role client would silently bypass all of that, so nothing in here
 *   constructs a client of its own.
 *
 * WHY THE RESULTS ARE DISCRIMINATED
 *   A thrown Postgres error is not something a person can read, and CLAUDE.md
 *   forbids showing one. Every failure returns `{ ok: false, error }` where
 *   `error` is already a sentence; the real detail goes to the server log
 *   through `logAndMask`, which is the only thing that ever sees it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logAndMask } from "@/lib/member-safe-error";
import {
  CHANGE_REQUEST_LIMITS,
  CHANGE_REQUEST_MESSAGE_SELECT,
  CHANGE_REQUEST_SELECT,
  OPEN_STATUSES,
  isChangeRequestPriority,
  isChangeRequestStatus,
  type AiTriage,
  type ChangeRequestMessageRow,
  type ChangeRequestPriority,
  type ChangeRequestRow,
  type ChangeRequestStatus,
  type DraftRequest,
} from "@/lib/change-requests";

// ─────────────────────────────────────────────────────────────────────────────
// Copy shown when a query fails. Never the database's own words.
// ─────────────────────────────────────────────────────────────────────────────

const LIST_ERROR =
  "We could not load the change requests just now. Refresh this page in a moment — nothing has been lost.";
const READ_ERROR =
  "We could not open that request just now. Refresh this page in a moment — nothing has been lost.";
const CREATE_ERROR =
  "We could not send that request just now. Your text is still on this page — please try again.";
const REPLY_ERROR =
  "We could not post that reply just now. Your text is still on this page — please try again.";
const UPDATE_ERROR = "We could not save that change just now. Please try again.";

/** The author roles the application is allowed to write. */
export type WritableAuthorRole = "requester" | "owner" | "assistant" | "system";

export type ListRequestsResult =
  | { ok: true; requests: ChangeRequestRow[] }
  | { ok: false; error: string };

/**
 * `request: null` means "no such request" (or none this caller may read — RLS
 * cannot tell the two apart and neither should the answer we give). It is still
 * `ok: true`, because nothing failed.
 */
export type GetRequestResult =
  | { ok: true; request: ChangeRequestRow | null; messages: ChangeRequestMessageRow[] }
  | { ok: false; error: string };

export type CreateRequestResult =
  | { ok: true; request: ChangeRequestRow; transcriptSaved: boolean }
  | { ok: false; error: string };

export type AddMessageResult =
  | { ok: true; message: ChangeRequestMessageRow }
  | { ok: false; error: string };

/**
 * `invalid: true` marks a failure caused by what the caller sent (an unknown
 * status, an empty patch) rather than by the database, so a route can answer
 * 400 instead of 500 without reading the sentence back.
 */
export type UpdateRequestResult =
  | { ok: true; request: ChangeRequestRow }
  | { ok: false; error: string; invalid?: boolean };

/** Default and ceiling for how many requests one list call returns. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** `category` is capped at 48 in migration 073; CHANGE_REQUEST_LIMITS omits it. */
const CATEGORY_LIMIT = 48;

// ─────────────────────────────────────────────────────────────────────────────
// Who is asking
// ─────────────────────────────────────────────────────────────────────────────

export interface ChangeRequestCaller {
  userId: string;
  /** Raw `portal_role`; the caller decides with `isStaffRole` / `isAdminRole`. */
  role: string | null;
  name: string | null;
  email: string | null;
}

/**
 * The signed-in caller, or null when there is no session.
 *
 * All four routes need the same three things — the id to gate on, the role to
 * gate on, and the name and email to stamp on a request so the queue reads as
 * people rather than uuids — so the lookup is here once and the routes stay
 * thin. `getUser()` rather than the middleware header: these are API routes, a
 * write is about to happen, and the session should be validated for it.
 */
export async function resolveCaller(sb: SupabaseClient): Promise<ChangeRequestCaller | null> {
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return null;

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role,first_name,last_name,email")
    .eq("id", user.id)
    .maybeSingle();

  const name =
    [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim() ||
    user.email ||
    null;

  return {
    userId: user.id,
    role: (profile?.portal_role as string | null) ?? null,
    name,
    email: (profile?.email as string | null) ?? user.email ?? null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Read
// ─────────────────────────────────────────────────────────────────────────────

export interface ListRequestsOptions {
  /** "mine" filters to `userId`; "all" leaves the filter to RLS. */
  scope: "mine" | "all";
  userId: string;
  /** One status, or the literal "open" for everything still owed an answer. */
  status?: string;
  limit?: number;
}

/**
 * The queue, newest activity first. `updated_at` rather than `created_at`: a
 * reply bumps the parent (migration 073's trigger), so a request somebody is
 * actually talking about rises instead of sinking under newer silent ones.
 */
export async function listRequests(
  sb: SupabaseClient,
  { scope, userId, status, limit }: ListRequestsOptions,
): Promise<ListRequestsResult> {
  let query = sb
    .from("change_requests")
    .select(CHANGE_REQUEST_SELECT)
    .order("updated_at", { ascending: false })
    .limit(Math.min(Math.max(1, limit ?? DEFAULT_LIMIT), MAX_LIMIT));

  if (scope === "mine") query = query.eq("requester_id", userId);
  if (status === "open") query = query.in("status", [...OPEN_STATUSES]);
  else if (isChangeRequestStatus(status)) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return { ok: false, error: logAndMask("change-requests:list", error, LIST_ERROR) };
  return { ok: true, requests: (data ?? []) as unknown as ChangeRequestRow[] };
}

/**
 * One request plus its whole thread, in the order it was written.
 *
 * The thread is fetched separately rather than as an embedded join: a failure
 * reading the messages must not read as "this request does not exist".
 */
export async function getRequest(sb: SupabaseClient, id: string): Promise<GetRequestResult> {
  const { data, error } = await sb
    .from("change_requests")
    .select(CHANGE_REQUEST_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error) return { ok: false, error: logAndMask("change-requests:get", error, READ_ERROR) };
  if (!data) return { ok: true, request: null, messages: [] };

  const { data: messages, error: messagesError } = await sb
    .from("change_request_messages")
    .select(CHANGE_REQUEST_MESSAGE_SELECT)
    .eq("request_id", id)
    .order("created_at", { ascending: true });
  if (messagesError) {
    return { ok: false, error: logAndMask("change-requests:get-thread", messagesError, READ_ERROR) };
  }

  return {
    ok: true,
    request: data as unknown as ChangeRequestRow,
    messages: (messages ?? []) as unknown as ChangeRequestMessageRow[],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Write
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One turn of the conversation the staff member had with the assistant while
 * writing the request. A bare string is read as an assistant turn, which is
 * what the pop-out sends.
 */
export type TranscriptTurn = string | { role?: unknown; body?: unknown; content?: unknown };

export interface CreateRequestInput {
  userId: string;
  draft: DraftRequest;
  triage: AiTriage | null;
  /** The assistant turns to keep with the request. May be empty. */
  transcript?: readonly TranscriptTurn[];
  requesterName?: string | null;
  requesterEmail?: string | null;
}

/**
 * Store a request and open its thread.
 *
 * THE TRANSCRIPT NEVER COSTS US THE REQUEST. The request row is inserted and
 * confirmed first; the opening messages go in afterwards in their own
 * statement. If that second insert fails, the caller still gets `ok: true` with
 * `transcriptSaved: false` — a request that reached ABCAC with no thread is a
 * cosmetic loss, and a staff member who typed it out and got an error instead
 * is a real one.
 */
export async function createRequest(
  sb: SupabaseClient,
  { userId, draft, triage, transcript, requesterName, requesterEmail }: CreateRequestInput,
): Promise<CreateRequestResult> {
  const { data, error } = await sb
    .from("change_requests")
    .insert({
      requester_id: userId,
      requester_name: requesterName ?? null,
      requester_email: requesterEmail ?? null,
      title: draft.title,
      body: draft.body,
      page_path: draft.page.path,
      page_label: draft.page.label,
      page_title: draft.page.title,
      surface: draft.page.surface,
      viewport: draft.page.viewport,
      priority: draft.priority,
      ai_triage: triage,
    })
    .select(CHANGE_REQUEST_SELECT)
    .single();

  if (error || !data) {
    return { ok: false, error: logAndMask("change-requests:create", error, CREATE_ERROR) };
  }
  const request = data as unknown as ChangeRequestRow;

  const transcriptSaved = await insertOpeningMessages(sb, {
    requestId: request.id,
    userId,
    authorName: requesterName ?? null,
    body: draft.body,
    transcript: transcript ?? [],
  });

  return { ok: true, request, transcriptSaved };
}

/**
 * The opening rows of a thread: the requester's own description, then each
 * assistant turn.
 *
 * `created_at` is set explicitly, one millisecond apart. The column defaults to
 * `now()`, which inside a single statement is the same value for every row —
 * the thread would then come back in whatever order Postgres felt like, and the
 * description could read as an answer to the assistant.
 */
async function insertOpeningMessages(
  sb: SupabaseClient,
  params: {
    requestId: string;
    userId: string;
    authorName: string | null;
    body: string;
    transcript: readonly TranscriptTurn[];
  },
): Promise<boolean> {
  const base = Date.now();
  const rows: Array<Record<string, unknown>> = [
    {
      request_id: params.requestId,
      author_id: params.userId,
      author_name: params.authorName,
      author_role: "requester",
      body: clampBody(params.body),
      created_at: new Date(base).toISOString(),
    },
  ];

  let offset = 1;
  for (const turn of params.transcript) {
    const body = clampBody(assistantTurnBody(turn));
    if (!body) continue;
    rows.push({
      request_id: params.requestId,
      // Null author_id: an assistant turn has no account behind it (073).
      author_id: null,
      author_name: "Assistant",
      author_role: "assistant",
      body,
      created_at: new Date(base + offset).toISOString(),
    });
    offset += 1;
  }

  const { error } = await sb.from("change_request_messages").insert(rows);
  if (error) {
    logAndMask("change-requests:transcript", error, CREATE_ERROR);
    return false;
  }
  return true;
}

/** The text of an assistant turn, or "" for anything else (a user turn included). */
function assistantTurnBody(turn: TranscriptTurn): string {
  if (typeof turn === "string") return turn;
  if (!turn || typeof turn !== "object") return "";
  const role = typeof turn.role === "string" ? turn.role : "assistant";
  if (role !== "assistant") return "";
  if (typeof turn.body === "string") return turn.body;
  if (typeof turn.content === "string") return turn.content;
  return "";
}

/** Fit a body inside migration 073's 1..8000 CHECK. "" means "do not insert". */
function clampBody(value: string): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  return trimmed.length > CHANGE_REQUEST_LIMITS.message
    ? trimmed.slice(0, CHANGE_REQUEST_LIMITS.message)
    : trimmed;
}

export interface AddMessageInput {
  requestId: string;
  userId: string;
  authorName?: string | null;
  /**
   * Decided by the ROUTE from the caller's role, never taken from the request
   * body: 'owner' is ABCAC's answer and a requester must not be able to write
   * one. The RLS policy in 073 refuses it too; this is the first of the two.
   */
  authorRole: WritableAuthorRole;
  body: string;
}

/** Add one message to an existing thread. */
export async function addMessage(
  sb: SupabaseClient,
  { requestId, userId, authorName, authorRole, body }: AddMessageInput,
): Promise<AddMessageResult> {
  const text = clampBody(body);
  if (!text) return { ok: false, error: "Write a reply first." };

  const { data, error } = await sb
    .from("change_request_messages")
    .insert({
      request_id: requestId,
      // 'assistant' and 'system' turns are written by the application, not by
      // an account, so they carry no author.
      author_id: authorRole === "assistant" || authorRole === "system" ? null : userId,
      author_name: authorName ?? null,
      author_role: authorRole,
      body: text,
    })
    .select(CHANGE_REQUEST_MESSAGE_SELECT)
    .single();

  if (error || !data) {
    return { ok: false, error: logAndMask("change-requests:reply", error, REPLY_ERROR) };
  }
  return { ok: true, message: data as unknown as ChangeRequestMessageRow };
}

export interface UpdateRequestInput {
  status?: string;
  priority?: string;
  category?: string | null;
  decisionNote?: string | null;
  /** The admin recording the decision. Setting it stamps `decided_at`. */
  decidedBy?: string | null;
}

/**
 * Triage a request. Admin-only by RLS; the route checks the role as well so a
 * staff session gets a 403 rather than an empty result set.
 *
 * Unknown status/priority values are dropped rather than sent: the CHECK
 * constraints would reject them, and a rejected statement reads to the admin as
 * "saving is broken" instead of "that is not a status".
 */
export async function updateRequest(
  sb: SupabaseClient,
  id: string,
  { status, priority, category, decisionNote, decidedBy }: UpdateRequestInput,
): Promise<UpdateRequestResult> {
  const patch: Record<string, unknown> = {};

  if (status !== undefined) {
    if (!isChangeRequestStatus(status)) {
      return { ok: false, error: "That is not a status a request can be in.", invalid: true };
    }
    const next: ChangeRequestStatus = status;
    patch.status = next;
  }
  if (priority !== undefined) {
    if (!isChangeRequestPriority(priority)) {
      return { ok: false, error: "That is not a priority a request can have.", invalid: true };
    }
    const next: ChangeRequestPriority = priority;
    patch.priority = next;
  }
  if (category !== undefined) {
    patch.category = clampOrNull(category, CATEGORY_LIMIT);
  }
  if (decisionNote !== undefined) {
    patch.decision_note = clampOrNull(decisionNote, CHANGE_REQUEST_LIMITS.decisionNote);
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "There was nothing to change.", invalid: true };
  }

  // Who answered, and when. Stamped from the server clock so the record of the
  // decision cannot be back-dated by whatever the browser sent.
  if (decidedBy) {
    patch.decided_by = decidedBy;
    patch.decided_at = new Date().toISOString();
  }

  const { data, error } = await sb
    .from("change_requests")
    .update(patch)
    .eq("id", id)
    .select(CHANGE_REQUEST_SELECT)
    .single();

  if (error || !data) {
    return { ok: false, error: logAndMask("change-requests:update", error, UPDATE_ERROR) };
  }
  return { ok: true, request: data as unknown as ChangeRequestRow };
}

function clampOrNull(value: string | null, max: number): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}
