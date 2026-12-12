"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { decideVerification } from "@/app/(admin)/admin/requests/decide-verification";
import { decideRequest } from "@/app/(admin)/admin/requests/decide-request";
import { logAndMask } from "@/lib/member-safe-error";
import { adminActionMessage } from "@/lib/admin-action-error";

// Staff-facing copy. Names the operation, never the table, column, constraint
// or error code — staff forward screenshots to the administrator. The provider
// detail goes to the browser console via logAndMask.
const UPDATE_FAILED =
  "This request could not be updated. Please try again, and contact ABCAC if it keeps happening.";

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
// Props are backward-compatible: existing callers pass only { table, id, status }.
const SERVER_DECISION = new Set(["name_change_requests", "reciprocity_requests"]);

function RequestReviewActionsControl({ table, id, status }: { table: string; id: string; status: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Cleared at the start of every attempt, so a successful retry does not leave
  // a stale failure under the buttons.
  const [notice, setNotice] = useState<string | null>(null);

  /** Buttons plus the inline notice, so every branch below reports failures the same way. */
  const shell = (controls: React.ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">{controls}</div>
      {notice && <p className="text-xs text-red-600">{notice}</p>}
    </div>
  );

  // ─── Name change + reciprocity: admin-gated server decision (write + audit + email) ───
  if (SERVER_DECISION.has(table)) {
    const decide = async (decision: "approve" | "deny" | "reopen") => {
      let note: string | undefined;
      if (decision === "deny") {
        const entered = window.prompt("Optional note to include in the email (denial reason):") ?? "";
        note = entered.trim() || undefined;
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
        router.refresh();
      } finally {
        setBusy(false);
      }
    };
    if (status === "pending" || status == null) {
      return shell(
        <>
          <Button size="sm" onClick={() => decide("approve")} disabled={busy}>Approve</Button>
          <Button size="sm" variant="outline" onClick={() => decide("deny")} disabled={busy}>Deny</Button>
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
      const { error } = await supabase.from(table).update(patch).eq("id", id);
      if (error) { setNotice(logAndMask("admin-request-review", error, UPDATE_FAILED)); return; }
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
