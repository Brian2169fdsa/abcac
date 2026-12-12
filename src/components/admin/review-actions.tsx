"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { decideDocument, type DocumentDecision } from "@/lib/document-decision";
import { Button } from "@/components/ui/button";

// Approve/reject for documents and ceu_records. The migration-005 status
// triggers email the member automatically when the status changes.
//
// For documents the write goes through decideDocument(), which returns the real
// failure (Approve used to be silently rejected by documents_status_check) and
// makes sure the member's in-app notification exists whether or not migration
// 048's trigger is installed in this database.
export function ReviewActions({
  table,
  id,
  status,
  memberId,
  documentType,
  fileName,
}: {
  table: "documents" | "ceu_records";
  id: string;
  status: string | null;
  /** documents only: who to notify, and what to call the document. */
  memberId?: string | null;
  documentType?: string | null;
  fileName?: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function set(next: string) {
    setBusy(true);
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
        if (!result.ok) { alert("Update failed: " + (result.error ?? "unknown error")); return; }
      } else {
        const patch: Record<string, unknown> = { status: next, reviewed_at: new Date().toISOString() };
        if (next === "rejected") patch.admin_notes = reason;
        const { error } = await supabase.from(table).update(patch).eq("id", id);
        if (error) { alert("Update failed: " + error.message); return; }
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

  if (status === "pending") {
    return (
      <div className="flex gap-2">
        <Button size="sm" variant="primary" onClick={() => set("approved")} disabled={busy}>Approve</Button>
        <Button size="sm" variant="outline" onClick={() => set("rejected")} disabled={busy}>Reject</Button>
      </div>
    );
  }
  return <Button size="sm" variant="ghost" onClick={() => set("pending")} disabled={busy}>Reopen</Button>;
}
