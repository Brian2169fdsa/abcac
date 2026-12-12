"use server";

// Admin → Change Requests: the owner's answers.
//
// ── EXPORTS ──────────────────────────────────────────────────────────────────
// This file carries the "use server" directive, so EVERY export must be an
// async function. A single `export const` here still type-checks, still lints
// and still passes the tests, and then breaks `next build` with
// "A 'use server' file can only export async functions" — which has bitten
// this repository before. Constants and helpers below are module-private on
// purpose; tests/change-request-console.test.ts reads this file and fails if an
// `export const` ever appears in it.
//
// ── SECURITY ─────────────────────────────────────────────────────────────────
// Every action re-reads the caller's `portal_role` from the cookie-bound
// session and gates on `isAdminRole`, which is deliberately FALSE for the
// limited-staff tier (src/lib/auth/roles.ts). The client is never trusted: the
// console hides the write controls for staff, but that is decoration — this is
// the boundary, alongside the admin-only UPDATE policy in migration 073.
//
// ── DECLINING ────────────────────────────────────────────────────────────────
// A decline REQUIRES a written reason, and that is enforced HERE, before any
// write happens — not merely in the textarea. The whole point of the feature is
// that the person who asked for a change is told why it is not being made, so a
// request can never be closed with silence. The reason is written to
// `decision_note` AND posted to the thread as an 'owner' turn, because the
// pop-out shows the requester the thread.

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import {
  CHANGE_REQUEST_LIMITS,
  isChangeRequestPriority,
  isChangeRequestStatus,
  priorityLabel,
  statusLabel,
  type ChangeRequestRow,
} from "@/lib/change-requests";
import {
  addMessage,
  getRequest,
  resolveCaller,
  updateRequest,
} from "@/lib/change-requests-server";

type ActionResult = { ok: true } | { ok: false; error: string };

const QUEUE_PATH = "/admin/change-requests";

/** Who the caller is, as read back from the cookie session (never from the client). */
interface Caller {
  userId: string;
  name: string;
}

async function requireAdmin(): Promise<
  | { ok: true; sb: ReturnType<typeof createSupabaseServerClient>; caller: Caller }
  | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return { ok: false, error: "unauthorized" };
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };
  return {
    ok: true,
    sb,
    caller: { userId: caller.userId, name: caller.name || caller.email || "ABCAC" },
  };
}

/**
 * The request as it stands, or a code. `getRequest` reports "not there" as
 * `ok: true, request: null` — RLS cannot tell a missing row from an unreadable
 * one — so a read FAILURE and a missing request are answered differently.
 */
async function loadRequest(
  sb: ReturnType<typeof createSupabaseServerClient>,
  requestId: string,
): Promise<{ ok: true; request: ChangeRequestRow } | { ok: false; error: string }> {
  const found = await getRequest(sb, requestId);
  if (!found.ok) return { ok: false, error: found.error };
  if (!found.request) return { ok: false, error: "request_not_found" };
  return { ok: true, request: found.request };
}

/** Best-effort audit entry. A failed log must never undo a decision that landed. */
async function audit(
  sb: ReturnType<typeof createSupabaseServerClient>,
  caller: Caller,
  action: string,
  requestId: string,
  details: Record<string, unknown>,
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
): Promise<void> {
  try {
    await sb.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action,
      target_table: "change_requests",
      target_id: requestId,
      details,
      ...(before ? { payload_before: before } : {}),
      ...(after ? { payload_after: after } : {}),
    });
  } catch {
    /* best-effort */
  }
}

function revalidate(requestId: string): void {
  revalidatePath(QUEUE_PATH);
  revalidatePath(`${QUEUE_PATH}/${requestId}`);
}

/**
 * Post an 'owner' turn — ABCAC answering. The RLS message policy refuses an
 * 'owner' turn from anyone but an admin, so this mirrors the database rather
 * than adding a second, softer rule.
 */
export async function replyToRequest(requestId: string, body: string): Promise<ActionResult> {
  if (!requestId) return { ok: false, error: "bad_request" };

  const trimmed = (body ?? "").trim();
  if (!trimmed) return { ok: false, error: "reply_empty" };
  if (trimmed.length > CHANGE_REQUEST_LIMITS.message) return { ok: false, error: "reply_too_long" };

  const gate = await requireAdmin();
  if (!gate.ok) return gate;
  const { sb, caller } = gate;

  const found = await loadRequest(sb, requestId);
  if (!found.ok) return found;

  const posted = await addMessage(sb, {
    requestId,
    userId: caller.userId,
    authorName: caller.name,
    authorRole: "owner",
    body: trimmed,
  });
  if (!posted.ok) return { ok: false, error: posted.error };

  await audit(sb, caller, "change_request_replied", requestId, {
    title: found.request.title,
    page_path: found.request.page_path,
    length: trimmed.length,
  });

  revalidate(requestId);
  return { ok: true };
}

/**
 * Set the status, with the decision note that goes with it.
 *
 * DECLINING REQUIRES A WRITTEN REASON. The check runs before the gate's write
 * and before anything is recorded, so there is no path — client bug, stale tab,
 * direct action invocation — that closes a request as declined with no reason
 * attached. The reason is also posted to the thread so the requester reads it
 * where they read everything else about their request.
 */
export async function setRequestStatus(
  requestId: string,
  status: string,
  note?: string | null,
): Promise<ActionResult> {
  if (!requestId) return { ok: false, error: "bad_request" };
  if (!isChangeRequestStatus(status)) return { ok: false, error: "bad_status" };

  const trimmedNote = (note ?? "").trim();
  if (status === "declined" && !trimmedNote) return { ok: false, error: "decision_note_required" };
  if (trimmedNote.length > CHANGE_REQUEST_LIMITS.decisionNote) {
    return { ok: false, error: "decision_note_too_long" };
  }

  const gate = await requireAdmin();
  if (!gate.ok) return gate;
  const { sb, caller } = gate;

  const found = await loadRequest(sb, requestId);
  if (!found.ok) return found;
  const before: ChangeRequestRow = found.request;

  const updated = await updateRequest(sb, requestId, {
    status,
    ...(trimmedNote ? { decisionNote: trimmedNote } : {}),
    decidedBy: caller.userId,
  });
  if (!updated.ok) return { ok: false, error: updated.error };

  // The thread is what the requester reads. A decline carries the reason as
  // ABCAC's own words; any other change leaves a short system note so the
  // history reads as a sequence of events rather than a silently moving chip.
  if (trimmedNote) {
    await addMessage(sb, {
      requestId,
      userId: caller.userId,
      authorName: caller.name,
      authorRole: "owner",
      body: trimmedNote,
    });
  } else {
    await addMessage(sb, {
      requestId,
      userId: caller.userId,
      authorName: caller.name,
      authorRole: "system",
      body: `Status changed to ${statusLabel(status)}.`,
    });
  }

  await audit(
    sb,
    caller,
    status === "declined" ? "change_request_declined" : "change_request_status_set",
    requestId,
    {
      title: before.title,
      page_path: before.page_path,
      note: trimmedNote || null,
    },
    { status: before.status },
    { status },
  );

  revalidate(requestId);
  return { ok: true };
}

/** Set the priority. No note required — a priority is not a decision. */
export async function setRequestPriority(requestId: string, priority: string): Promise<ActionResult> {
  if (!requestId) return { ok: false, error: "bad_request" };
  if (!isChangeRequestPriority(priority)) return { ok: false, error: "bad_priority" };

  const gate = await requireAdmin();
  if (!gate.ok) return gate;
  const { sb, caller } = gate;

  const found = await loadRequest(sb, requestId);
  if (!found.ok) return found;
  const before = found.request;

  const updated = await updateRequest(sb, requestId, { priority });
  if (!updated.ok) return { ok: false, error: updated.error };

  await audit(
    sb,
    caller,
    "change_request_priority_set",
    requestId,
    { title: before.title, priority: priorityLabel(priority) },
    { priority: before.priority },
    { priority },
  );

  revalidate(requestId);
  return { ok: true };
}
