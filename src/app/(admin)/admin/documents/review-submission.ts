"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { isUuid, requireStaffCaller, staffFailure, writeStaffAudit, type StaffActionFailure } from "@/lib/auth/staff-action";

// Staff review of a member's CEU record or uploaded document: approve, reject,
// ask for a revision (documents only) or reopen a decided one. ADMIN-GATED.
//
// Replaces the browser-side UPDATE in components/admin/review-actions.tsx. The
// decision is written with the service-role client after the caller's role is
// re-checked, and the admin_audit_log row is written here with the real
// outcome.
//
// Telling the member is done by the database, exactly as before: the
// status-change triggers of migration 005 (email via the events function) and
// migration 048 (in-app notification, with admin_notes as its body) fire on the
// UPDATE below. This action therefore sends nothing itself.

export type ReviewTable = "ceu_records" | "documents";
/** The status to move the record to. "pending" = reopen a decided record. */
export type ReviewDecision = "approved" | "rejected" | "needs_revision" | "pending";

type ReviewResult = { ok: true } | StaffActionFailure;

/** Statuses a decision may move a record to, per table (no CHECK constraint
 *  exists on either column — migration 001 — so this list is the guard).
 *  `needs_revision` is a documents-only status (migration 048). */
const DECISIONS: Record<ReviewTable, readonly ReviewDecision[]> = {
  ceu_records: ["approved", "rejected", "pending"],
  documents: ["approved", "rejected", "needs_revision", "pending"],
};

const PAGES: Record<ReviewTable, { admin: string; member: string }> = {
  ceu_records: { admin: "/admin/ceus", member: "/account/ceus" },
  documents: { admin: "/admin/documents", member: "/account/documents" },
};

const MAX_NOTE = 2000;

const STALE = "This record was already updated by someone else. The list has been refreshed.";

/** A record with no status is treated as pending, as the queues do. */
const norm = (status: unknown): string => (typeof status === "string" && status ? status : "pending");

/**
 * @param expectedStatus the status staff were looking at when they clicked. The
 *   decision is refused (`already_decided`) when the record has moved on, so a
 *   stale page or a second reviewer never silently overwrites a decision.
 * @param note shared with the member (stored as admin_notes). Optional for a
 *   rejection, required for "needs revision", ignored otherwise.
 */
export async function reviewSubmission(
  table: ReviewTable,
  id: string,
  decision: ReviewDecision,
  expectedStatus: string | null,
  note?: string | null,
): Promise<ReviewResult> {
  if (table !== "ceu_records" && table !== "documents") return staffFailure("bad_request");
  if (!isUuid(id)) return staffFailure("bad_request");
  if (!DECISIONS[table].includes(decision)) return staffFailure("bad_request");
  if (expectedStatus != null && typeof expectedStatus !== "string") return staffFailure("bad_request");
  if (note != null && typeof note !== "string") return staffFailure("bad_request");
  const trimmedNote = (note ?? "").trim();
  if (trimmedNote.length > MAX_NOTE) return staffFailure("note_too_long", `Keep the note under ${MAX_NOTE} characters.`);
  if (decision === "needs_revision" && !trimmedNote) {
    return staffFailure("note_required", "Tell the member what needs to be revised.");
  }

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;

  const admin = createSupabaseAdminClient();
  const { data: current, error: loadError } = await admin
    .from(table)
    .select("id,member_id,status")
    .eq("id", id)
    .maybeSingle();
  if (loadError) return staffFailure("load_failed", `Could not load the record: ${loadError.message}`);
  if (!current) return staffFailure("not_found");

  const rawStatus = (current as { status?: string | null }).status ?? null;
  const currentStatus = norm(rawStatus);
  if (currentStatus !== norm(expectedStatus)) return staffFailure("already_decided", STALE);
  // A decision applies to a pending record; reopening applies to a decided one.
  if (decision === "pending" && currentStatus === "pending") {
    return staffFailure("not_decided", "This record is already pending review.");
  }
  if (decision !== "pending" && currentStatus !== "pending") return staffFailure("already_decided", STALE);

  // Reopening returns the record to the queue, so it is no longer "reviewed";
  // the earlier note is kept until the next decision replaces it.
  const patch: Record<string, unknown> = {
    status: decision,
    reviewed_at: decision === "pending" ? null : new Date().toISOString(),
  };
  // Always written on a decision: null clears a note left by an earlier,
  // reopened decision so the member is never shown a stale reason.
  if (decision !== "pending") {
    patch.admin_notes = decision === "approved" ? null : trimmedNote || null;
  }

  // Compare-and-set on the status just read.
  const write = admin.from(table).update(patch).eq("id", id);
  const { data: changed, error } = await (rawStatus === null
    ? write.is("status", null)
    : write.eq("status", rawStatus)
  ).select("id");
  if (error) return staffFailure("update_failed", `Update failed: ${error.message}`);
  if (!changed || changed.length === 0) return staffFailure("already_decided", STALE);

  const memberId = (current as { member_id?: string | null }).member_id ?? null;
  await writeStaffAudit(admin, {
    adminId: caller.userId,
    action: `${table}_${decision}`,
    targetTable: table,
    targetId: id,
    details: {
      status: decision,
      previous_status: currentStatus,
      member_id: memberId,
      ...(decision !== "pending" && decision !== "approved" && trimmedNote ? { note: trimmedNote } : {}),
    },
  });

  revalidatePath(PAGES[table].admin);
  if (memberId) revalidatePath(`/admin/members/${memberId}`);
  revalidatePath(PAGES[table].member);
  revalidatePath("/account");
  return { ok: true };
}
