"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { decideVerification } from "@/app/(admin)/admin/requests/decide-verification";
import { decideRequest } from "@/app/(admin)/admin/requests/decide-request";
import {
  denialNoteLine,
  normalizeDenialReason,
  readRequestRow,
  requestAuditPayloads,
  DENIAL_REASON_MAX,
} from "@/lib/request-decision";
import { describeError, logAndMask } from "@/lib/member-safe-error";
import { adminActionMessage } from "@/lib/admin-action-error";

// Staff-facing copy. Names the operation, never the table, column, constraint
// or error code — staff forward screenshots to the administrator. The provider
// detail goes to the browser console via logAndMask.
const UPDATE_FAILED =
  "This request could not be updated. Please try again, and contact ABCAC if it keeps happening.";

// What the denial email says when the reviewer sends no note. Shown in the
// preview, so "the member is told nothing but the outcome" is visible BEFORE
// Deny is pressed rather than discovered afterwards.
const PREVIEW_NO_NOTE =
  "No note — the member is emailed only that the request could not be approved at this time.";

// Approve/deny a member request (name change, verification, reciprocity).
//
// Every decision (a) writes the result + a decided timestamp, (b) records an
// admin_audit_log entry, and (c) emails the member/requester the outcome.
//
//  • verification_requests → dedicated one-click Verified / Not Verified flow
//    (decideVerification — emails the requester; PRESERVED unchanged).
//  • name_change_requests + reciprocity_requests → admin-gated decideRequest
//    server action (emails the member; for approved OUT-of-Arizona reciprocity
//    transfers it also notifies the destination board email on the request).
//  • any other table → generic client-side Complete/Reject fallback.
//
// ── THE DENIAL REASON ────────────────────────────────────────────────────────
// A denial on the two decideRequest tables is EMAILED to the member, and the
// reviewer's note is interpolated into that email and stored on the row. It
// used to be collected with `window.prompt`, which cannot trim it, bound it or
// show it back — and which a browser or embedded webview that suppresses
// dialogs answers with `null`, so the denial went out with no reason at all and
// afterwards looked exactly like a denial from a reviewer who chose to give
// none. It is now a textarea with a bound and a character count
// (src/lib/request-decision.ts), with the note shown back as the member will
// read it, and sending without one is a separately labelled button. Modelled on
// the revoke panel in member-cert-manage.tsx.
//
// ── THE AUDIT ROW ────────────────────────────────────────────────────────────
// The fallback branch's own insert recorded `details: null` and neither
// payload_before nor payload_after, while five other writers in this repo fill
// both. It now snapshots the row before the write. The pre-read can fail, and
// supabase-js reports a failed read as `data: null` with no throw, so
// readRequestRow() tells "read it", "it is not there" and "the read failed"
// apart — the entry omits payload_before in the last two cases rather than
// writing a null that reads as a fact about the row.
//
// Props are backward-compatible: existing callers pass only { table, id, status }.
const SERVER_DECISION = new Set(["name_change_requests", "reciprocity_requests"]);

function RequestReviewActionsControl({ table, id, status }: { table: string; id: string; status: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Cleared at the start of every attempt, so a successful retry does not leave
  // a stale failure under the buttons.
  const [notice, setNotice] = useState<string | null>(null);
  // Deny is two steps: open the reason panel, then send. Nothing is written
  // until the reviewer has seen what the member will be sent.
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");

  /** Buttons plus the inline notice, so every branch below reports failures the same way. */
  const shell = (controls: React.ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">{controls}</div>
      {notice && <p className="text-xs text-red-600">{notice}</p>}
    </div>
  );

  // ─── Name change + reciprocity: admin-gated server decision (write + audit + email) ───
  if (SERVER_DECISION.has(table)) {
    const trimmedReason = reason.trim();
    // The line the member will read, from the helper that holds the label the
    // server action interpolates — so the preview cannot say one thing and the
    // email another without a test failing.
    const notePreview = denialNoteLine(reason);

    const decide = async (decision: "approve" | "deny" | "reopen") => {
      let note: string | undefined;
      if (decision === "deny") {
        const normalized = normalizeDenialReason(reason);
        if (!normalized.ok) { setNotice(adminActionMessage(normalized.error)); return; }
        note = normalized.reason ?? undefined;
      }
      setBusy(true);
      setNotice(null);
      try {
        const res = await decideRequest(table, id, decision, note);
        // decideRequest returns either a machine token (forbidden, bad_request)
        // or a sentence it wrote for staff; adminActionMessage turns the first
        // into English and passes the second through. It never returns provider
        // text — the action masks that itself.
        if (!res.ok) { setNotice(adminActionMessage(res.error)); return; }
        setDenying(false);
        setReason("");
        router.refresh();
      } finally {
        setBusy(false);
      }
    };

    if (status === "pending" || status == null) {
      if (denying) {
        return (
          <div className="flex flex-col gap-1">
            <div className="rounded-lg border border-red-200 bg-red-50 p-3">
              <p className="text-sm font-semibold text-red-900">Deny this request?</p>
              <p className="mt-1 text-xs text-red-900/80">
                The member is emailed that the request could not be approved. The note below is
                added to that email, saved on the record and written to the audit log.
              </p>
              <label className="mt-2 block">
                <span className="mb-1 block text-xs font-semibold text-red-900">
                  Reason <span className="font-normal">(optional — the member reads this)</span>
                </span>
                <textarea
                  className="w-full rounded-lg border border-red-300 bg-white px-2 py-1.5 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                  rows={3}
                  value={reason}
                  maxLength={DENIAL_REASON_MAX}
                  onChange={(e) => setReason(e.target.value)}
                  disabled={busy}
                />
              </label>
              <p className="mt-1 text-xs text-red-900/80">
                {trimmedReason.length} of {DENIAL_REASON_MAX} characters.
              </p>
              <div className="mt-2 rounded-lg border border-red-200 bg-white p-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  What the member will read
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted">
                  {notePreview ?? PREVIEW_NO_NOTE}
                </p>
              </div>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => decide("deny")} disabled={busy}>
                  {busy ? "Denying…" : trimmedReason ? "Deny and send this note" : "Deny with no reason"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { setDenying(false); setReason(""); setNotice(null); }}
                  disabled={busy}
                >
                  Cancel
                </Button>
              </div>
            </div>
            {notice && <p className="text-xs text-red-600">{notice}</p>}
          </div>
        );
      }
      return shell(
        <>
          <Button size="sm" onClick={() => decide("approve")} disabled={busy}>Approve</Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => { setDenying(true); setNotice(null); }}
            disabled={busy}
          >
            Deny…
          </Button>
        </>,
      );
    }
    return shell(
      <Button size="sm" variant="ghost" onClick={() => decide("reopen")} disabled={busy}>Reopen</Button>,
    );
  }

  // ─── Verification: one-click decision via admin-gated server action ───
  if (table === "verification_requests") {
    const decide = async (result: "verified" | "not_verified") => {
      setBusy(true);
      setNotice(null);
      try {
        const res = await decideVerification(id, result);
        if (!res.ok) { setNotice(adminActionMessage(res.error)); return; }
        router.refresh();
      } finally {
        setBusy(false);
      }
    };

    const reopen = async () => {
      setBusy(true);
      setNotice(null);
      try {
        const supabase = createSupabaseBrowserClient();
        const { error } = await supabase
          .from("verification_requests")
          .update({ status: "pending", completed_at: null, verification_result: null, verified_at: null })
          .eq("id", id);
        if (error) { setNotice(logAndMask("admin-request-reopen", error, UPDATE_FAILED)); return; }
        router.refresh();
      } finally {
        setBusy(false);
      }
    };

    if (status === "pending") {
      return shell(
        <>
          <Button size="sm" onClick={() => decide("verified")} disabled={busy}>Verified</Button>
          <Button size="sm" variant="outline" onClick={() => decide("not_verified")} disabled={busy}>Not Verified</Button>
        </>,
      );
    }
    return shell(<Button size="sm" variant="ghost" onClick={reopen} disabled={busy}>Reopen</Button>);
  }

  // ─── All other request tables: generic Complete/Reject ───
  async function set(next: string) {
    setBusy(true);
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const patch: Record<string, unknown> = { status: next };
      // All non-verification request tables track the review time via reviewed_at.
      patch.reviewed_at = next === "pending" ? null : new Date().toISOString();
      // The audit's "before", taken while the row still holds it. A failed read
      // is reported as a failure rather than as an empty row, so the entry can
      // say it does not know instead of claiming a null.
      const before = await readRequestRow(supabase, table, id);
      const { error } = await supabase.from(table).update(patch).eq("id", id);
      if (error) { setNotice(logAndMask("admin-request-review", error, UPDATE_FAILED)); return; }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        const payloads = requestAuditPayloads({ patch, before });
        const { error: auditError } = await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: `${table}_${next}`,
          target_table: table,
          target_id: id,
          details: payloads.details,
          ...(payloads.before ? { payload_before: payloads.before } : {}),
          payload_after: payloads.after,
        });
        // Best-effort: the decision has landed and a missing audit row must not
        // undo it. But a swallowed failure is exactly how a trail goes quiet,
        // and supabase-js resolves a failed insert, so the failure is read off
        // the result rather than waited for in the catch.
        if (auditError) console.error(`[admin-request-audit] ${describeError(auditError)}`);
      } catch (caught) {
        console.error(`[admin-request-audit] ${describeError(caught)}`);
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (status === "pending") {
    return shell(
      <>
        <Button size="sm" onClick={() => set("completed")} disabled={busy}>Complete</Button>
        <Button size="sm" variant="outline" onClick={() => set("rejected")} disabled={busy}>Reject</Button>
      </>,
    );
  }
  return shell(<Button size="sm" variant="ghost" onClick={() => set("pending")} disabled={busy}>Reopen</Button>);
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so RequestReviewActionsControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function RequestReviewActions(props: React.ComponentProps<typeof RequestReviewActionsControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Deciding requests" />;
  return <RequestReviewActionsControl {...props} />;
}
