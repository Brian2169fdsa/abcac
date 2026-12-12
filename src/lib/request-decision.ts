// ABCAC — what a staff decision on the member REQUEST queues collects, and what
// the audit log records about it.
//
// The three request queues (/admin/requests, plus the three panels on a
// member's page) decide `name_change_requests`, `verification_requests` and
// `reciprocity_requests`. This module holds two things the controlling
// component, src/components/admin/request-review-actions.tsx, used to get
// wrong.
//
// ── 1. THE DENIAL REASON IS THE BODY OF AN EMAIL ────────────────────────────
// A denial on name_change_requests / reciprocity_requests goes out by email.
// The reviewer's note is interpolated into that email by the server action
// (src/app/(admin)/admin/requests/decide-request.ts — the "Reviewer note:"
// fragment in each denial body) and is also stored on the row as
// `admin_notes`. It used to be collected with `window.prompt`, which cannot be
// trimmed, bounded, re-read or looked at before the send — and which a browser
// or embedded webview that suppresses dialogs answers with `null`. The denial
// then went out with no reason at all, and afterwards looked exactly like a
// denial from a reviewer who chose to give none. `normalizeDenialReason` is now
// the one place the text is trimmed and bounded, and the control shows the note
// back before it sends.
//
// The surrounding email body is built inside that "use server" module and
// cannot be imported into a client component, so the preview here reproduces
// only the fragment the note itself becomes. DENIAL_NOTE_LABEL is the label the
// action uses, and tests/admin-request-decision.test.ts pins it against that
// file's source so the two cannot drift apart unnoticed.
//
// ── 2. THE AUDIT ROW HAD NO BEFORE AND NO AFTER ─────────────────────────────
// `admin_audit_log` carries `payload_before` / `payload_after` JSONB
// (032_audit_log_automation_columns.sql:19-20) and five other writers fill
// them: admin/change-requests/actions.ts, admin/invoices/invoice-actions.ts,
// admin/finance/payments/[id]/refund-actions.ts, admin/content/actions.ts and
// lib/automation/dispatch.ts. The component's own insert wrote `details: null`
// and neither payload, so a decision left a trail saying an action happened and
// nothing about what the row looked like on either side of it.
//
// ── THE READ THAT FEEDS `payload_before` ────────────────────────────────────
// supabase-js RESOLVES a failed query: `const { data } = await …` hands back
// `data: null` with the error only on the resolved result, and try/catch never
// fires. `null` is therefore BOTH "no such row" and "the read failed", and
// writing a null payload for either would put a statement in the audit log that
// nothing checked. `readRequestRow` keeps the three cases apart and
// `requestAuditPayloads` omits `payload_before` rather than inventing one,
// recording in `details` which of the three happened.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeError } from "@/lib/member-safe-error";

/**
 * How long a denial reason may be.
 *
 * `admin_notes` is TEXT and has no limit of its own, which is the problem: an
 * unbounded paste from a browser dialog became both a database value and the
 * body of an outbound email nobody had read. 2000 matches `REVOKE_REASON_MAX`
 * (src/lib/cert-revocation.ts), the other staff-written reason that is stored
 * on a row and audited, so the console has one answer to "how long may a
 * reason be" rather than two.
 */
export const DENIAL_REASON_MAX = 2000;

/**
 * The label `decide-request.ts` puts in front of the note in the denial email.
 *
 * Kept here so the console can show the reviewer the line the member will read.
 * The action builds its own body and this is not that builder — it is the one
 * fragment of it the note becomes, and the test pins the two together.
 */
export const DENIAL_NOTE_LABEL = "Reviewer note:";

/** Trim and bound the denial reason that is emailed and stored. */
export function normalizeDenialReason(
  raw: string | null | undefined,
): { ok: true; reason: string | null } | { ok: false; error: "reason_too_long" } {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length > DENIAL_REASON_MAX) return { ok: false, error: "reason_too_long" };
  return { ok: true, reason: trimmed || null };
}

/**
 * The line the member will read, or null when there is no note.
 *
 * `null` is a real outcome and the control renders it as such: a denial with no
 * reason has to be a visible choice at the moment it is made, which is exactly
 * what the suppressed dialog took away.
 */
export function denialNoteLine(raw: string | null | undefined): string | null {
  const normalized = normalizeDenialReason(raw);
  const reason = normalized.ok ? normalized.reason : (raw ?? "").trim();
  return reason ? `${DENIAL_NOTE_LABEL} ${reason}` : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// The before/after snapshot
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The column the audit payloads carry.
 *
 * `reviewed_at` is deliberately not one of them. It is a timestamp the write
 * itself mints, so a payload claiming its value would either reproduce the
 * audit row's own `created_at` (002_admin_portal.sql:34) to the millisecond or
 * disagree with it. The precedent does the same: the invoice void writes
 * `paid_at: null` on the row and records only `{ status }`.
 */
export const REQUEST_SNAPSHOT_COLUMNS = "status";

/** A request row as it stood before the decision. */
export interface RequestRowSnapshot {
  status?: string | null;
}

/**
 * The outcome of the pre-write read, with the three cases kept apart: the row
 * was read, the row is not there (deleted, or invisible to this role), or the
 * read FAILED and nothing is known.
 */
export type RequestBefore =
  | { ok: true; row: RequestRowSnapshot | null }
  | { ok: false };

/** Where `payload_before` came from, recorded on every entry. */
export type RequestBeforeSource = "read" | "missing" | "unavailable";

/**
 * Read the row as it stands, for the audit's `payload_before`.
 *
 * Never throws and never reports a failure as an empty result — see the header
 * note on supabase-js resolving failed queries. The caller carries on either
 * way: a decision must not be blocked because its audit snapshot could not be
 * taken, but the audit must not then claim to know what it does not.
 */
export async function readRequestRow(
  supabase: SupabaseClient,
  table: string,
  id: string,
): Promise<RequestBefore> {
  try {
    const { data, error } = await supabase
      .from(table)
      .select(REQUEST_SNAPSHOT_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) {
      // Staff console: this is the browser console, the same channel
      // logAndMask writes to from a client component. Nothing is shown.
      console.error(`[admin-request-before] ${describeError(error)}`);
      return { ok: false };
    }
    return { ok: true, row: (data as RequestRowSnapshot | null) ?? null };
  } catch (caught) {
    console.error(`[admin-request-before] ${describeError(caught)}`);
    return { ok: false };
  }
}

/** What an audit insert should carry about one request decision. */
export interface RequestAuditPayloads {
  details: Record<string, unknown>;
  /** Absent when the row could not be read — never a null standing in for it. */
  before?: Record<string, unknown>;
  after: Record<string, unknown>;
}

/**
 * The `details` / `payload_before` / `payload_after` for one decision.
 *
 * `after` is the patch that was written, narrowed to the audited columns;
 * `before` is the SAME keys read off the row beforehand, so the two are
 * directly comparable — the shape the other five writers use and the shape
 * /admin/automation/runs/[id] renders back.
 *
 * `before` is omitted entirely when the row could not be read, and
 * `details.before_source` says which of the three cases it was. An omitted
 * payload is a gap somebody can see; a null one reads as a fact about the row.
 */
export function requestAuditPayloads(args: {
  /** The patch actually written to the row. */
  patch: Record<string, unknown>;
  before: RequestBefore;
  /** The normalized, member-facing reason, when the decision carried one. */
  reason?: string | null;
}): RequestAuditPayloads {
  const { patch, before, reason } = args;

  const after: Record<string, unknown> = {};
  for (const field of [REQUEST_SNAPSHOT_COLUMNS] as const) {
    if (field in patch) after[field] = patch[field] ?? null;
  }

  const row = before.ok ? before.row : null;
  const source: RequestBeforeSource = before.ok ? (before.row ? "read" : "missing") : "unavailable";

  let snapshot: Record<string, unknown> | null = null;
  if (row) {
    snapshot = {};
    for (const field of Object.keys(after)) {
      snapshot[field] = row[field as keyof RequestRowSnapshot] ?? null;
    }
  }

  return {
    details: {
      status: patch[REQUEST_SNAPSHOT_COLUMNS] ?? null,
      reason: reason ?? null,
      before_source: source,
    },
    ...(snapshot ? { before: snapshot } : {}),
    after,
  };
}
