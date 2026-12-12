"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  decideDocument,
  documentDecisionNotification,
  documentDecisionPatch,
  type DocumentDecision,
} from "@/lib/document-decision";
import { ceuDecisionNotification, ensureNotification } from "@/lib/notification-events";
import {
  ceuDecisionPatch,
  normalizeReviewReason,
  readReviewRow,
  reviewAuditEntry,
  REVIEW_REASON_MAX,
} from "@/lib/review-decision";
import { Button } from "@/components/ui/button";
import { describeError, logAndMask } from "@/lib/member-safe-error";
import { adminActionMessage } from "@/lib/admin-action-error";
import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";

// Staff-facing copy. Names the operation, never the table, column, constraint
// or error code: staff forward screenshots to the administrator, and a
// constraint string in one is noise at best. The real detail goes to the
// browser console via logAndMask.
const UPDATE_FAILED =
  "This review could not be updated. Please try again, and contact ABCAC if it keeps happening.";

// Shown in the preview when the reason box is empty, so "the member gets no
// explanation" is visible before Reject is pressed rather than after.
const PREVIEW_NO_BODY =
  "No note — the member is told the decision and nothing else.";

// A row with no member on it cannot be notified at all (both notification
// builders return null without a member id).
const PREVIEW_NO_MEMBER =
  "This record names no member, so no notification is sent. The reason is still saved on the record and in the audit log.";

// Approve/reject for documents and ceu_records.
//
// Migration 005's status triggers call notify_events(), which posts to an Edge
// Function and no-ops while the Vault secrets are unset — neither table has
// ever produced an in-app notification from that trigger.
//
// For documents the write goes through decideDocument(), which returns the real
// failure (Approve used to be silently rejected by documents_status_check) and
// makes sure the member's in-app notification exists whether or not migration
// 048's trigger is installed in this database.
//
// ── THE REJECTION REASON ─────────────────────────────────────────────────────
// It used to be collected with `window.prompt`. That reason is stored on the
// row AND is the body of the member's notification, and the dialog could not
// trim it, bound it, show it back, or be re-read before sending — and where a
// browser or an embedded webview suppresses `prompt` it returns null, so the
// decision went through with no reason and the member was told nothing. It is
// now a textarea with a bound (src/lib/review-decision.ts) and a preview of
// the exact notification the member would receive, built by the same functions
// that write it. Modelled on the revoke panel in member-cert-manage.tsx.
//
// ── THE AUDIT ROW ────────────────────────────────────────────────────────────
// Every decision records payload_before / payload_after, read off the row
// before the write. The pre-read can fail, and supabase-js reports a failed
// read as `data: null` with no throw, so readReviewRow() distinguishes "read
// it", "it is not there" and "the read failed" — the audit omits
// payload_before in the last two cases rather than writing a null that reads
// as a fact.
function ReviewActionsControl({
  table,
  id,
  status,
  memberId,
  documentType,
  fileName,
  courseName,
  hours,
}: {
  table: "documents" | "ceu_records";
  id: string;
  status: string | null;
  /** Who to notify. Required for the member to hear about the decision. */
  memberId?: string | null;
  documentType?: string | null;
  fileName?: string | null;
  /** ceu_records only: what to call the hours in the member's notification. */
  courseName?: string | null;
  hours?: number | string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Reject is two steps: open the reason panel, then send. Nothing is written
  // until the admin has seen what the member will read.
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  const trimmedReason = reason.trim();
  const documentTarget = {
    id,
    member_id: memberId ?? null,
    document_type: documentType ?? null,
    file_name: fileName ?? null,
  };
  const ceuTarget = {
    member_id: memberId ?? null,
    course_name: courseName ?? null,
    hours: hours ?? null,
  };

  // Exactly the notification a rejection would send, from the same builders the
  // write uses — so the preview cannot drift from what is sent.
  const preview =
    table === "documents"
      ? documentDecisionNotification("rejected", documentTarget, trimmedReason)
      : ceuDecisionNotification("rejected", ceuTarget, trimmedReason);

  async function set(next: string) {
    setBusy(true);
    // Clear the previous failure, so a successful retry does not leave a stale
    // error sitting under the buttons.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const normalized = normalizeReviewReason(next === "rejected" ? reason : null);
      if (!normalized.ok) { setNotice(adminActionMessage(normalized.error)); return; }
      const decisionReason = normalized.reason;
      const patch =
        table === "documents"
          ? documentDecisionPatch(next as DocumentDecision, decisionReason)
          : ceuDecisionPatch(next, decisionReason);

      // The audit's "before", taken while the row still holds it. A failed read
      // is reported as a failure rather than as an empty row, so the entry can
      // say it does not know instead of claiming a null.
      const before = await readReviewRow(supabase, table, id);

      if (table === "documents") {
        const result = await decideDocument(supabase, {
          target: documentTarget,
          decision: next as DocumentDecision,
          reason: decisionReason,
        });
        // decideDocument returns describeError(error) — the raw provider
        // sentence. It is useful in the console and never safe on screen, so
        // the UI is the boundary that masks it.
        if (!result.ok) { setNotice(logAndMask("admin-review-document", result.error, UPDATE_FAILED)); return; }
      } else {
        const { error } = await supabase.from(table).update(patch).eq("id", id);
        if (error) { setNotice(logAndMask("admin-review-ceu", error, UPDATE_FAILED)); return; }
        // CEU decisions get the same one-write treatment as documents.
        await ensureNotification(
          supabase,
          ceuDecisionNotification(next, ceuTarget, decisionReason),
          "admin/ceus:notify",
        );
      }

      try {
        const { data: { user } } = await supabase.auth.getUser();
        const { error: auditError } = await supabase.from("admin_audit_log").insert(
          reviewAuditEntry({
            table,
            id,
            decision: next,
            adminId: user?.id ?? null,
            patch,
            before,
            reason: decisionReason,
          }),
        );
        // Best-effort: the decision has landed and a missing audit row must not
        // undo it. But a swallowed failure is exactly how a trail goes quiet,
        // and supabase-js resolves a failed insert, so the error is read off
        // the result rather than waited for in the catch.
        if (auditError) console.error(`[admin-review-audit] ${describeError(auditError)}`);
      } catch (caught) {
        console.error(`[admin-review-audit] ${describeError(caught)}`);
      }

      setRejecting(false);
      setReason("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const subject = table === "documents" ? "this document" : "these CEU hours";

  return (
    <div className="flex flex-col gap-1">
      {status === "pending" ? (
        rejecting ? (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3">
            <p className="text-sm font-semibold text-red-900">Reject {subject}?</p>
            <label className="mt-2 block">
              <span className="mb-1 block text-xs font-semibold text-red-900">
                Reason <span className="font-normal">(optional — the member reads this)</span>
              </span>
              <textarea
                className="w-full rounded-lg border border-red-300 bg-white px-2 py-1.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                rows={3}
                value={reason}
                maxLength={REVIEW_REASON_MAX}
                onChange={(e) => setReason(e.target.value)}
                disabled={busy}
              />
            </label>
            <p className="mt-1 text-xs text-red-900/80">
              {trimmedReason.length} of {REVIEW_REASON_MAX} characters. It is saved on the record
              and written to the audit log.
            </p>
            <div className="mt-2 rounded-lg border border-red-200 bg-white p-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                What the member will be sent
              </p>
              {preview ? (
                <>
                  <p className="mt-1 text-xs font-semibold text-ink">{preview.title}</p>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-muted">
                    {preview.body ?? PREVIEW_NO_BODY}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-xs text-muted">{PREVIEW_NO_MEMBER}</p>
              )}
            </div>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="primary" onClick={() => set("rejected")} disabled={busy}>
                {busy ? "Rejecting…" : "Reject and notify"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { setRejecting(false); setReason(""); setNotice(null); }}
                disabled={busy}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button size="sm" variant="primary" onClick={() => set("approved")} disabled={busy}>Approve</Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => { setRejecting(true); setNotice(null); }}
              disabled={busy}
            >
              Reject…
            </Button>
          </div>
        )
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => set("pending")} disabled={busy}>Reopen</Button>
        </div>
      )}
      {notice && <p className="text-xs text-red-600">{notice}</p>}
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so ReviewActionsControl's own hook order is untouched. The
 * limited-staff tier holds SELECT-only RLS policies: its writes here would
 * fail, and an UPDATE would fail SILENTLY (no rows matched, no error), so the
 * control is not drawn for it at all.
 */
export function ReviewActions(props: React.ComponentProps<typeof ReviewActionsControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Approving and rejecting" />;
  return <ReviewActionsControl {...props} />;
}
