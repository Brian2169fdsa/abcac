// ABCAC — what a staff decision on the review queues writes, and what the
// audit log records about it.
//
// The two review queues (/admin/documents and /admin/ceus, plus both panels on
// a member's page) are approve / reject / reopen controls on `documents` and
// `ceu_records`. Two things about them were wrong and both live here now.
//
// ── 1. THE REJECTION REASON IS MEMBER-FACING TEXT ───────────────────────────
// It is stored in `admin_notes` and it is the BODY of the member's in-app
// notification (src/lib/document-decision.ts, src/lib/notification-events.ts).
// It used to be collected with `window.prompt`, which cannot be trimmed,
// bounded, re-read or reviewed before sending — and which some browsers and
// embedded webviews suppress outright, returning null, so the decision went
// through with no reason at all and nobody was told. `normalizeReviewReason`
// is the one place the text is trimmed and bounded; the control renders a
// textarea and a preview of the notification the member would receive.
//
// ── 2. THE AUDIT ROW HAD NO BEFORE AND NO AFTER ─────────────────────────────
// `admin_audit_log` carries `payload_before` / `payload_after` JSONB
// (migration 032_audit_log_automation_columns.sql:19-20) and six other write
// paths fill them — change-requests/actions.ts, invoices/invoice-actions.ts,
// finance/payments/[id]/refund-actions.ts, content/actions.ts,
// lib/automation/dispatch.ts, and the run detail page that READS them back.
// These two queues wrote neither, so a document or a CEU record decided in
// this console left a trail that said an action happened and nothing about
// what the row looked like on either side of it. For a certification board
// that is the audit trail failing at the moment it matters.
//
// ── THE READ THAT FEEDS `payload_before` ────────────────────────────────────
// supabase-js RESOLVES a failed query: `const { data } = await …` hands back
// `data: null` with the error discarded, and try/catch never fires. `null` is
// therefore BOTH "no such row" and "the read failed", and writing a null
// payload for either would put a statement in the audit log that nothing
// checked. `readReviewRow` keeps the three cases apart and `reviewAuditEntry`
// omits `payload_before` rather than inventing one, recording in `details`
// which of the three happened.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

/** The two tables the review control decides on. */
export type ReviewTable = "documents" | "ceu_records";

/**
 * How long a rejection reason may be.
 *
 * `admin_notes` is TEXT and has no limit of its own, which is the problem: an
 * unbounded paste from a browser dialog became both a database value and a
 * notification body nobody had read. 2000 matches `REVOKE_REASON_MAX`
 * (src/lib/cert-revocation.ts), the other staff-written reason that is stored
 * on a row and audited, so the console has one answer to "how long may a
 * reason be" rather than two.
 */
export const REVIEW_REASON_MAX = 2000;

/** Trim and bound the member-facing rejection reason. */
export function normalizeReviewReason(
  raw: string | null | undefined,
): { ok: true; reason: string | null } | { ok: false; error: "reason_too_long" } {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length > REVIEW_REASON_MAX) return { ok: false, error: "reason_too_long" };
  return { ok: true, reason: trimmed || null };
}

/**
 * The patch a CEU decision writes.
 *
 * The documents branch has `documentDecisionPatch` in
 * src/lib/document-decision.ts; this is its counterpart, lifted out of the
 * component so that the audit payload is derived from the same object the
 * write is, not from a second description of it.
 */
export function ceuDecisionPatch(
  decision: string,
  reason?: string | null,
  now: Date = new Date(),
): Record<string, unknown> {
  const patch: Record<string, unknown> = { status: decision, reviewed_at: now.toISOString() };
  if (decision === "rejected") patch.admin_notes = reason?.trim() || null;
  return patch;
}

// ─────────────────────────────────────────────────────────────────────────────
// The before/after snapshot
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The columns the audit payloads carry, when the decision writes them.
 *
 * `reviewed_at` is deliberately NOT one of them. It is a timestamp the write
 * itself mints, so a payload claiming its value would be reproducing the
 * audit row's own `created_at` (migration 002_admin_portal.sql:34) to the
 * millisecond or disagreeing with it. The precedent does the same: the invoice
 * void writes `paid_at: null` and records only `{ status }`.
 */
const AUDIT_FIELDS = ["status", "admin_notes"] as const;

/** The columns `readReviewRow` reads. Both tables have all of them (001). */
export const REVIEW_SNAPSHOT_COLUMNS = "status,admin_notes";

/** A review row as it stood before the decision. */
export interface ReviewRowSnapshot {
  status?: string | null;
  admin_notes?: string | null;
}

/**
 * The outcome of the pre-write read, with the three cases kept apart:
 * the row was read, the row is not there (deleted, or RLS-invisible), or the
 * read FAILED and nothing is known.
 */
export type ReviewBefore =
  | { ok: true; row: ReviewRowSnapshot | null }
  | { ok: false };

/**
 * Read the row as it stands, for the audit's `payload_before`.
 *
 * Never throws and never reports a failure as an empty result — see the header
 * note on supabase-js resolving failed queries. The caller carries on either
 * way: a decision must not be blocked because its audit snapshot could not be
 * taken, but the audit must not then claim to know what it does not.
 */
export async function readReviewRow(
  supabase: SupabaseClient,
  table: ReviewTable,
  id: string,
): Promise<ReviewBefore> {
  try {
    const { data, error } = await supabase
      .from(table)
      .select(REVIEW_SNAPSHOT_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) {
      // Staff console: this is the browser console, the same channel
      // logAndMask writes to from a client component. Nothing is shown.
      console.error(`[admin-review-before] ${describeError(error)}`);
      return { ok: false };
    }
    return { ok: true, row: (data as ReviewRowSnapshot | null) ?? null };
  } catch (caught) {
    console.error(`[admin-review-before] ${describeError(caught)}`);
    return { ok: false };
  }
}

/** Where `payload_before` came from, recorded on every entry. */
export type ReviewBeforeSource = "read" | "missing" | "unavailable";

/** The `admin_audit_log` row a review decision writes. */
export interface ReviewAuditEntry {
  admin_id: string | null;
  action: string;
  target_table: ReviewTable;
  target_id: string;
  details: Record<string, unknown>;
  payload_before?: Record<string, unknown>;
  payload_after?: Record<string, unknown>;
}

/**
 * The audit row for one review decision.
 *
 * `payload_after` is the patch that was written, narrowed to AUDIT_FIELDS;
 * `payload_before` is the SAME keys read off the row beforehand, so the two
 * are directly comparable — which is the shape the other six writers use and
 * the shape /admin/automation/runs/[id] renders back.
 *
 * `payload_before` is omitted entirely when the row could not be read, and
 * `details.before_source` says which of the three cases it was. An omitted
 * payload is a gap somebody can see; a null one reads as a fact.
 */
export function reviewAuditEntry(args: {
  table: ReviewTable;
  id: string;
  decision: string;
  adminId?: string | null;
  /** The patch actually written to the row. */
  patch: Record<string, unknown>;
  before: ReviewBefore;
  /** The normalized, member-facing reason, or null. */
  reason?: string | null;
}): ReviewAuditEntry {
  const { table, id, decision, adminId, patch, before, reason } = args;

  const after: Record<string, unknown> = {};
  for (const field of AUDIT_FIELDS) {
    if (field in patch) after[field] = patch[field] ?? null;
  }

  const row = before.ok ? before.row : null;
  const source: ReviewBeforeSource = before.ok ? (before.row ? "read" : "missing") : "unavailable";

  let snapshot: Record<string, unknown> | null = null;
  if (row) {
    snapshot = {};
    for (const field of Object.keys(after)) {
      snapshot[field] = row[field as keyof ReviewRowSnapshot] ?? null;
    }
  }

  return {
    admin_id: adminId ?? null,
    action: `${table}_${decision}`,
    target_table: table,
    target_id: id,
    details: {
      status: decision,
      reason: reason ?? null,
      before_source: source,
    },
    ...(snapshot ? { payload_before: snapshot } : {}),
    payload_after: after,
  };
}
