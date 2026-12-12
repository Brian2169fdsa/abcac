"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { decideDocument, type DocumentDecision } from "@/lib/document-decision";
import { ceuDecisionNotification, ensureNotification } from "@/lib/notification-events";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";

// Staff-facing copy. Names the operation, never the table, column, constraint
// or error code: staff forward screenshots to the administrator, and a
// constraint string in one is noise at best. The real detail goes to the
// browser console via logAndMask.
const UPDATE_FAILED =
  "This review could not be updated. Please try again, and contact ABCAC if it keeps happening.";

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

  async function set(next: string) {
    setBusy(true);
    // Clear the previous failure, so a successful retry does not leave a stale
    // error sitting under the buttons.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      let reason: string | null = null;
      if (next === "rejected") {
        reason = (window.prompt("Reason (optional, shared with the member):") ?? "") || null;
      }

      if (table === "documents") {
        const result = await decideDocument(supabase, {
          target: { id, member_id: memberId ?? null, document_type: documentType ?? null, file_name: fileName ?? null },
          decision: next as DocumentDecision,
          reason,
        });
        // decideDocument returns describeError(error) — the raw provider
        // sentence. It is useful in the console and never safe on screen, so
        // the UI is the boundary that masks it.
        if (!result.ok) { setNotice(logAndMask("admin-review-document", result.error, UPDATE_FAILED)); return; }
      } else {
        const patch: Record<string, unknown> = { status: next, reviewed_at: new Date().toISOString() };
        if (next === "rejected") patch.admin_notes = reason;
        const { error } = await supabase.from(table).update(patch).eq("id", id);
        if (error) { setNotice(logAndMask("admin-review-ceu", error, UPDATE_FAILED)); return; }
        // CEU decisions get the same one-write treatment as documents.
        await ensureNotification(
          supabase,
          ceuDecisionNotification(next, { member_id: memberId ?? null, course_name: courseName ?? null, hours: hours ?? null }, reason),
          "admin/ceus:notify",
        );
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: `${table}_${next}`,
          target_table: table,
          target_id: id,
          details: { status: next },
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      {status === "pending" ? (
        <div className="flex gap-2">
          <Button size="sm" variant="primary" onClick={() => set("approved")} disabled={busy}>Approve</Button>
          <Button size="sm" variant="outline" onClick={() => set("rejected")} disabled={busy}>Reject</Button>
        </div>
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
