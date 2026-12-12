// ABCAC — what an application decision writes, what proves it landed, and what
// the member is told once it has.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// `/admin/applications` is where a packet is approved or rejected. A PostgREST
// UPDATE that matches zero rows is NOT an error, so a control that reported
// success from `!error` alone told staff the decision was saved when it may not
// have been — and then wrote the member's notification and the audit row
// anyway. `writeLanded` (src/lib/scoped-write.ts) closed the row-count half of
// that. Two things it does not cover live here.
//
//   1. A ROW CAME BACK IS NOT THE DECISION CAME BACK. Migration 029's
//      `guard_application_write()` trigger pins `status`, `reviewed_at`,
//      `admin_notes` and `est_completion` to their OLD values for any caller
//      that is not `is_admin()` or the service role. A BEFORE UPDATE trigger
//      that rewrites NEW still counts as an updated row, so `RETURNING` hands
//      back one row and the row count says "landed" while the decision was
//      discarded. So the write asks for the columns BACK and they are compared
//      with what was asked for. Today the limited-staff tier (064) holds no
//      UPDATE policy on `applications` at all, so its write matches nothing and
//      the row count already catches it; this is the guard for the trigger
//      itself, and for the day `is_admin()` is widened — which 064's own header
//      warns about in as many words.
//   2. THE MEMBER MUST BE TOLD SECOND, AND ONLY WHAT IS TRUE. A decision that
//      was recorded but whose notification insert failed is a THIRD outcome,
//      not a success and not a missed write: the member does not know, and the
//      one person who can tell them is the reviewer who is still looking at the
//      screen. `ensureNotification` resolves rather than throwing and returns
//      that failure in its result, which the caller has to read.
//
// ── THE REVIEWER NOTE ───────────────────────────────────────────────────────
// `applications.admin_notes` is MEMBER-FACING: it is printed to the member
// under the heading "Note from ABCAC" on /account/applications and in the
// packet workspace, and the rejection notification tells them to go and read
// it. It could only be written from /admin/members/[id], so the reviewer
// rejecting a packet in the queue could not leave the note the member is sent
// to find. The patch builder below carries it, in the SAME statement as the
// status, so one write is proved once and the note cannot land without the
// decision or the decision without the note.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";
import { applicationStatusNotification, ensureNotification } from "@/lib/notification-events";
import { normalizeReviewReason } from "@/lib/review-decision";
import { writeLanded } from "@/lib/scoped-write";

/**
 * The columns the decision write asks for back.
 *
 * `reviewed_at` is deliberately not among them: the write mints it, and
 * comparing a timestamp the caller generated against the one the row stored
 * proves nothing while risking a false failure. `id` is what `writeLanded`
 * reads the count from.
 */
export const APPLICATION_DECISION_PROOF_COLUMNS = "id,status,admin_notes";

/** Shown to STAFF when the row came back without the decision in it. */
export const APPLICATION_DECISION_NOT_RECORDED =
  "Nothing was saved and the member has not been told — the record came back without the status you chose. "
  + "Reload the page to see where it stands, and ask an administrator whether your access level may decide applications.";

/**
 * Shown to STAFF when the decision IS recorded and the member's notification
 * is not. Says both halves: the half that is done must not be re-attempted,
 * and the half that is not done is now a person's job.
 */
export const APPLICATION_DECISION_NOT_NOTIFIED =
  "The status was saved, but the member's notification could not be written, so they have not been told. "
  + "Message the member yourself — the decision is recorded and does not need saving again.";

/** What the reviewer asked for: a status, and optionally a member-facing note. */
export interface ApplicationDecision {
  status: string;
  /**
   * The normalized note, or `undefined` for "leave it alone" — which is what a
   * surface that does not offer the note, or a reviewer who did not touch it,
   * means. `null` is "clear it", and is a different instruction.
   */
  note?: string | null;
}

/**
 * The patch one decision writes.
 *
 * `admin_notes` appears only when the reviewer actually changed the note, so a
 * surface without the field cannot blank a note somebody else wrote from the
 * member's page.
 */
export function applicationDecisionPatch(
  decision: ApplicationDecision,
  now: Date = new Date(),
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    status: decision.status,
    reviewed_at: now.toISOString(),
  };
  if (decision.note !== undefined) patch.admin_notes = decision.note;
  return patch;
}

/**
 * Trim and bound the reviewer note.
 *
 * Delegates to `normalizeReviewReason`, the same helper the document and CEU
 * rejection reasons use, so the console has ONE answer to "how long may
 * staff-written member-facing text be" and one `reason_too_long` token for it
 * (translated by `adminActionMessage`). Empty becomes `null`, never `""`: the
 * member's page renders the note on `a.admin_notes &&`, and an empty string
 * would be a note that exists and says nothing.
 */
export function normalizeReviewerNote(
  raw: string | null | undefined,
): { ok: true; note: string | null } | { ok: false; error: "reason_too_long" } {
  const normalized = normalizeReviewReason(raw);
  return normalized.ok ? { ok: true, note: normalized.reason } : normalized;
}

/** How the note reads for comparison: trimmed, with absent and empty the same. */
export function sameReviewerNote(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim() === (b ?? "").trim();
}

/**
 * Did the decision land?
 *
 * `rows` is the `data` of the `.select(APPLICATION_DECISION_PROOF_COLUMNS)`-ed
 * update. The three answers are the three different things to say:
 *
 *   • `no_row`     — nothing matched. The record is gone, or RLS refused.
 *   • `not_applied` — a row came back holding something other than what was
 *                     asked for (point 1 in the header).
 *   • `recorded`   — the decision is in the database and the member may be told.
 *
 * A row shape that cannot be read AS a row — a count, a bare object with none
 * of the proof columns — reads as `not_applied` rather than as success: the
 * bias of src/lib/scoped-write.ts, for the same reason. Nothing here guesses
 * in the direction of telling a member something happened.
 */
export type DecisionProof = "recorded" | "not_applied" | "no_row";

export function applicationDecisionProof(
  rows: unknown,
  patch: Record<string, unknown>,
): DecisionProof {
  if (!Array.isArray(rows) || rows.length === 0) return "no_row";
  const row = rows[0];
  if (typeof row !== "object" || row === null) return "not_applied";
  const written = row as Record<string, unknown>;
  if (!("status" in written)) return "not_applied";
  if ((written.status ?? null) !== (patch.status ?? null)) return "not_applied";
  if ("admin_notes" in patch) {
    if (!("admin_notes" in written)) return "not_applied";
    if (!sameReviewerNote(written.admin_notes as string | null, patch.admin_notes as string | null)) {
      return "not_applied";
    }
  }
  return "recorded";
}

/**
 * The `admin_audit_log` row for one decision.
 *
 * `details.status` keeps the shape /admin/applications' stage history already
 * reads (src/lib/application-stages.ts). The two additions record what the
 * reviewer did and what the member now knows, and each appears only when it
 * was actually established: an omitted key is a gap a reader can see, where a
 * `false` or a `null` would read as a finding. An audit row that says the
 * member was notified when they were not is the same class of untruth this
 * whole module exists to stop.
 */
export function applicationDecisionAudit(args: {
  id: string;
  status: string;
  adminId?: string | null;
  /** Whether the reviewer's note was part of this write. */
  noteWritten?: boolean;
  /** Whether the member now has a notification — omit when none was owed. */
  notified?: boolean | null;
}): Record<string, unknown> {
  const details: Record<string, unknown> = { status: args.status };
  if (args.noteWritten !== undefined) details.note_written = args.noteWritten;
  if (args.notified !== null && args.notified !== undefined) details.member_notified = args.notified;
  return {
    admin_id: args.adminId ?? undefined,
    action: "application_status",
    target_table: "applications",
    target_id: args.id,
    details,
  };
}

/**
 * Is this reviewer about to reject a packet without the note the member will be
 * sent to read?
 *
 * Not a refusal — a reviewer may genuinely have nothing to add, and blocking
 * the decision would be worse than the gap. But the member's own page prints
 * "Not approved — see reviewer notes below" and the rejection notification
 * says "Open your application to see the reviewer's notes", so an empty note
 * leaves them looking for something that is not there.
 */
export function rejectingWithoutNote(status: string, note: string | null | undefined): boolean {
  return status === "rejected" && (note ?? "").trim() === "";
}

// ─────────────────────────────────────────────────────────────────────────────
// The write, in order
//
// Lifted out of src/components/admin/app-status-control.tsx so the ORDER is
// testable without a browser — the same reason src/lib/document-decision.ts
// holds the document queue's equivalent. The component keeps what only a
// component can do: collecting the note, and choosing the sentence to show.
// ─────────────────────────────────────────────────────────────────────────────

/** Why a decision did not go through. Each one is a different thing to say. */
export type DecisionFailure =
  /** The UPDATE itself was refused. `detail` carries the provider text. */
  | "write_error"
  /** Nothing matched: the record is gone, or RLS refused the write silently. */
  | "no_row"
  /** A row came back without the decision in it (migration 029's guard). */
  | "not_applied";

export interface DecideApplicationResult {
  /** True only when the decision is PROVED to be in the database. */
  ok: boolean;
  failure?: DecisionFailure;
  /**
   * Provider text for `write_error`, for the CALLER to log and mask. Returned
   * raw on purpose: masking is the UI's job (logAndMask), and a module that
   * masked it first would throw away the only copy of the real reason.
   */
  detail?: unknown;
  /**
   * Whether the member now has (or already had) a notification for this
   * decision. `null` means none was owed: the status did not move, or it is one
   * the member is not told about.
   */
  notified: boolean | null;
  /**
   * True when the decision landed and the notification insert FAILED. The
   * decision stands; the member does not know. Staff have to be told which.
   */
  notifyFailed: boolean;
  /** False when the audit row could not be written. Never fails the decision. */
  audited: boolean;
}

/**
 * Record one application decision and, only once it is proved, notify the
 * member and write the audit row.
 *
 * Nothing after the proof can undo the decision, and nothing before it may
 * announce one. `ensureNotification` is idempotent inside a short window, so a
 * double-clicked Save cannot produce two notifications.
 */
export async function decideApplication(
  supabase: SupabaseClient,
  args: {
    id: string;
    status: string;
    /**
     * The status the row held when the page was drawn. A notification is owed
     * only when the status MOVES — a reviewer fixing a typo in the note of a
     * decision the member was already told about is not a second decision.
     */
    previousStatus?: string | null;
    /** The normalized note, or `undefined` to leave the column alone. */
    note?: string | null;
    memberId?: string | null;
    appType?: string | null;
  },
  now: Date = new Date(),
): Promise<DecideApplicationResult> {
  const patch = applicationDecisionPatch({ status: args.status, note: args.note }, now);

  const { data: changed, error } = await supabase
    .from("applications")
    .update(patch)
    .eq("id", args.id)
    .select(APPLICATION_DECISION_PROOF_COLUMNS);
  if (error) {
    return { ok: false, failure: "write_error", detail: error, notified: null, notifyFailed: false, audited: false };
  }
  // The row count first, then what the row holds. Both are checked before the
  // member is told anything at all.
  if (!writeLanded(changed)) {
    return { ok: false, failure: "no_row", notified: null, notifyFailed: false, audited: false };
  }
  if (applicationDecisionProof(changed, patch) !== "recorded") {
    return { ok: false, failure: "not_applied", notified: null, notifyFailed: false, audited: false };
  }

  // Proved. Only now.
  let notified: boolean | null = null;
  let notifyFailed = false;
  if (args.status !== (args.previousStatus ?? null)) {
    const notice = await ensureNotification(
      supabase,
      applicationStatusNotification(args.status, {
        member_id: args.memberId ?? null,
        app_type: args.appType ?? null,
      }),
      "admin/applications:notify",
      now,
    );
    // ensureNotification RESOLVES rather than throwing, so its result is the
    // only place a failed insert appears. `notified: false` with no error is
    // not a failure — it is a status the member is not told about
    // ('submitted'), or an application with nobody to tell.
    notified = notice.notified;
    notifyFailed = Boolean(notice.error);
  }

  let audited = false;
  try {
    const { data: auth } = await supabase.auth.getUser();
    const { error: auditError } = await supabase.from("admin_audit_log").insert(
      applicationDecisionAudit({
        id: args.id,
        status: args.status,
        adminId: auth?.user?.id ?? null,
        noteWritten: args.note === undefined ? undefined : true,
        notified,
      }),
    );
    // Best-effort: the decision has landed and a missing audit row must not
    // undo it. But supabase-js resolves a failed insert, so a swallowed error
    // is how a trail goes quiet — it is read off the result rather than waited
    // for in the catch.
    if (auditError) console.error(`[admin-app-status-audit] ${describeError(auditError)}`);
    else audited = true;
  } catch (caught) {
    console.error(`[admin-app-status-audit] ${describeError(caught)}`);
  }

  return { ok: true, notified, notifyFailed, audited };
}
