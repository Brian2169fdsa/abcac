"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";

const UPDATE_FAILED = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

// Approve/reject for documents and ceu_records. The migration-005 status
// triggers email the member automatically when the status changes.
function ReviewActionsControl({ table, id, status }: { table: "documents" | "ceu_records"; id: string; status: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function set(next: string) {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const patch: Record<string, unknown> = { status: next, reviewed_at: new Date().toISOString() };
      if (next === "rejected") {
        const note = window.prompt("Reason (optional, shared with the member):") ?? "";
        patch.admin_notes = note || null;
      }
      const { error } = await supabase.from(table).update(patch).eq("id", id);
      if (error) { alert(logAndMask("admin-review-action", error, UPDATE_FAILED)); return; }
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

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so ReviewActionsControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function ReviewActions(props: React.ComponentProps<typeof ReviewActionsControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Approving and rejecting" />;
  return <ReviewActionsControl {...props} />;
}
