// ABCAC — staff decisions on a member document (Approve / Reject / Reopen).
//
// Two things had to be true for a decision to reach the member and neither
// could be assumed:
//
//   1. The write has to land. 'approved' was rejected by the live
//      documents_status_check until migration 058 widened it, so Approve
//      silently did nothing. The update's error is now returned to the caller
//      instead of being dropped.
//   2. The member has to be told. Migration 048 installed
//      trg_notify_document_status, which writes the notification row for an
//      approved/rejected document. We cannot verify from here whether that
//      trigger is present in the deployed database, so after a decision this
//      module CHECKS for the notification the trigger would have written and
//      inserts it only if it is missing — the member gets exactly one, whether
//      or not the trigger is installed.
//
// Titles below are byte-identical to 048's so the existence check matches the
// trigger's own row. Admins may insert notifications under the
// "admin_all_notifications" policy (034).

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

export type DocumentDecision = "approved" | "rejected" | "pending";

/** The `documents` row being decided on. */
export interface DocumentDecisionTarget {
  id: string;
  member_id?: string | null;
  document_type?: string | null;
  file_name?: string | null;
}

export interface DocumentNotificationRow {
  member_id: string;
  category: "documents";
  title: string;
  body: string | null;
  link: string;
}

/** How long before "now" a notification still counts as this decision's. */
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;

/** Member-facing link for every document notification. */
export const DOCUMENT_NOTIFICATION_LINK = "/account/documents";

/**
 * The notification title for a decision — the same string migration 048's
 * trigger builds, so a trigger-written row is recognized rather than doubled.
 */
export function documentDecisionTitle(
  decision: DocumentDecision,
  target: Pick<DocumentDecisionTarget, "document_type" | "file_name">,
): string | null {
  const label = target.document_type?.trim() || target.file_name?.trim() || "document";
  if (decision === "approved") return `Document accepted: ${label}`;
  if (decision === "rejected") return `Document not accepted: ${label}`;
  return null; // Reopen ('pending') is not a decision the member is notified about.
}

/**
 * The notification a decision owes the member, or null when the decision is not
 * one members hear about (Reopen) or the row has no member.
 */
export function documentDecisionNotification(
  decision: DocumentDecision,
  target: DocumentDecisionTarget,
  reason?: string | null,
): DocumentNotificationRow | null {
  const memberId = (target.member_id ?? "").trim();
  const title = documentDecisionTitle(decision, target);
  if (!memberId || !title) return null;
  return {
    member_id: memberId,
    category: "documents",
    title,
    body: reason?.trim() || null,
    link: DOCUMENT_NOTIFICATION_LINK,
  };
}

/** The patch written to the `documents` row for a decision. */
export function documentDecisionPatch(
  decision: DocumentDecision,
  reason?: string | null,
  now: Date = new Date(),
): Record<string, unknown> {
  const patch: Record<string, unknown> = { status: decision, reviewed_at: now.toISOString() };
  if (decision === "rejected") patch.admin_notes = reason?.trim() || null;
  return patch;
}

export interface DecideDocumentResult {
  ok: boolean;
  /** Staff-facing failure detail (this runs in the admin panel, not the portal). */
  error?: string;
  /** True when the member has a notification for this decision. */
  notified: boolean;
}

/**
 * Apply a staff decision to a document and make sure the member is notified.
 *
 * The status write is the part that must succeed: if it fails, nothing else is
 * attempted and the error comes back for the caller to show. The notification
 * is best-effort — a member who sees "Approved" on the page is not blocked by a
 * notification that could not be written.
 */
export async function decideDocument(
  supabase: SupabaseClient,
  args: { target: DocumentDecisionTarget; decision: DocumentDecision; reason?: string | null },
): Promise<DecideDocumentResult> {
  const { target, decision, reason } = args;
  const since = new Date(Date.now() - DEDUPE_WINDOW_MS).toISOString();

  const { error } = await supabase
    .from("documents")
    .update(documentDecisionPatch(decision, reason))
    .eq("id", target.id);
  if (error) return { ok: false, error: describeError(error), notified: false };

  const notification = documentDecisionNotification(decision, target, reason);
  if (!notification) return { ok: true, notified: false };

  try {
    // Did migration 048's trigger already write it? Match on the exact title.
    const { data: existing } = await supabase
      .from("notifications")
      .select("id")
      .eq("member_id", notification.member_id)
      .eq("title", notification.title)
      .gte("created_at", since)
      .limit(1)
      .maybeSingle();
    if (existing) return { ok: true, notified: true };

    const { error: insertError } = await supabase.from("notifications").insert(notification);
    if (insertError) {
      console.error(`[admin/documents:notify] ${describeError(insertError)}`);
      return { ok: true, notified: false };
    }
    return { ok: true, notified: true };
  } catch (err) {
    console.error(`[admin/documents:notify] ${describeError(err)}`);
    return { ok: true, notified: false };
  }
}
