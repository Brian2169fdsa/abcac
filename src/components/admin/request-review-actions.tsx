"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { decideVerification, reopenVerification } from "@/app/(admin)/admin/requests/decide-verification";
import { decideRequest } from "@/app/(admin)/admin/requests/decide-request";

// Approve/deny a member request (name change, verification, reciprocity).
//
// Every decision (a) writes the result + a decided timestamp, (b) records an
// admin_audit_log entry, and (c) emails the member/requester the outcome.
//
//  • verification_requests → dedicated Verified / Not Verified flow
//    (decideVerification — emails the requester + member). "Not Verified" asks
//    for an optional reason that is stored as admin_notes and shown to the
//    member as "Note from ABCAC". Reopen is the admin-gated reopenVerification.
//  • name_change_requests + reciprocity_requests → admin-gated decideRequest
//    server action (emails the member; for approved OUT-of-Arizona reciprocity
//    transfers it also notifies the destination board email on the request).
//  • any other table → generic client-side Complete/Reject fallback.
//
// Props are backward-compatible: existing callers pass only { table, id, status }.
const SERVER_DECISION = new Set(["name_change_requests", "reciprocity_requests"]);

/** Staff-readable text for the error codes the decision actions return. */
function describeError(code: string): string {
  switch (code) {
    case "already_decided": return "This request was already decided (possibly by another staff member). The list has been refreshed.";
    case "not_decided": return "This request is already pending.";
    case "not_found": return "This request no longer exists.";
    case "unauthorized": return "Your session expired. Sign in again.";
    case "forbidden": return "Your account is not authorized to decide requests.";
    case "missing_new_name": return "This request has no new name or member on file, so it cannot be approved.";
    default: return code;
  }
}

export function RequestReviewActions({ table, id, status }: { table: string; id: string; status: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [askReason, setAskReason] = useState(false);
  const [reason, setReason] = useState("");

  const fail = (code: string) => {
    alert("Update failed: " + describeError(code));
    if (code === "already_decided" || code === "not_decided" || code === "not_found") router.refresh();
  };

  // ─── Name change + reciprocity: admin-gated server decision (write + audit + email) ───
  if (SERVER_DECISION.has(table)) {
    const decide = async (decision: "approve" | "deny" | "reopen") => {
      let note: string | undefined;
      if (decision === "deny") {
        const entered = window.prompt("Reason for the denial (optional, shared with the member). Cancel to go back:");
        if (entered === null) return; // Cancel must not deny the request.
        note = entered.trim() || undefined;
      }
      setBusy(true);
      try {
        const res = await decideRequest(table, id, decision, note);
        if (!res.ok) { fail(res.error); return; }
        router.refresh();
      } finally {
        setBusy(false);
      }
    };
    if (status === "pending" || status == null) {
      return (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => decide("approve")} disabled={busy}>Approve</Button>
          <Button size="sm" variant="outline" onClick={() => decide("deny")} disabled={busy}>Deny</Button>
        </div>
      );
    }
    return <Button size="sm" variant="ghost" onClick={() => decide("reopen")} disabled={busy}>Reopen</Button>;
  }

  // ─── Verification: one-click decision via admin-gated server action ───
  if (table === "verification_requests") {
    const decide = async (result: "verified" | "not_verified", note?: string) => {
      setBusy(true);
      try {
        const res = await decideVerification(id, result, note);
        if (!res.ok) { fail(res.error); return; }
        if (res.noteSaved === false) {
          alert("The decision was saved, but the note could not be stored: database migration 059 (verification staff note) has not been applied yet.");
        }
        setAskReason(false);
        setReason("");
        router.refresh();
      } finally {
        setBusy(false);
      }
    };

    const reopen = async () => {
      setBusy(true);
      try {
        const res = await reopenVerification(id);
        if (!res.ok) { fail(res.error); return; }
        router.refresh();
      } finally {
        setBusy(false);
      }
    };

    if (status === "pending" || status == null) {
      if (askReason) {
        return (
          <div className="w-64 space-y-2">
            <label className="block text-xs font-semibold">
              Reason (optional — shown to the member as “Note from ABCAC”)
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                maxLength={2000}
                className="mt-1 w-full rounded-lg border border-line bg-bg p-2 text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
            </label>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => decide("not_verified", reason)} disabled={busy}>Confirm Not Verified</Button>
              <Button size="sm" variant="ghost" onClick={() => { setAskReason(false); setReason(""); }} disabled={busy}>Cancel</Button>
            </div>
          </div>
        );
      }
      return (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => decide("verified")} disabled={busy}>Verified</Button>
          <Button size="sm" variant="outline" onClick={() => setAskReason(true)} disabled={busy}>Not Verified</Button>
        </div>
      );
    }
    return <Button size="sm" variant="ghost" onClick={reopen} disabled={busy}>Reopen</Button>;
  }

  // ─── All other request tables: generic Complete/Reject ───
  async function set(next: string) {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const patch: Record<string, unknown> = { status: next };
      // All non-verification request tables track the review time via reviewed_at.
      patch.reviewed_at = next === "pending" ? null : new Date().toISOString();
      const { error } = await supabase.from(table).update(patch).eq("id", id);
      if (error) { alert("Update failed: " + error.message); return; }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: `${table}_${next}`,
          target_table: table,
          target_id: id,
          details: null,
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (status === "pending") {
    return (
      <div className="flex gap-2">
        <Button size="sm" onClick={() => set("completed")} disabled={busy}>Complete</Button>
        <Button size="sm" variant="outline" onClick={() => set("rejected")} disabled={busy}>Reject</Button>
      </div>
    );
  }
  return <Button size="sm" variant="ghost" onClick={() => set("pending")} disabled={busy}>Reopen</Button>;
}
