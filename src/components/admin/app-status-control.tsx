"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";

const UPDATE_FAILED = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

const STATUSES = ["submitted", "under_review", "approved", "rejected"];
const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Set an application's status (migration-005 trigger emails the member on change).
function AppStatusControlControl({ id, status }: { id: string; status: string | null }) {
  const router = useRouter();
  const [value, setValue] = useState(status ?? "submitted");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.from("applications")
        .update({ status: value, reviewed_at: new Date().toISOString() })
        .eq("id", id);
      if (error) { alert(logAndMask("admin-app-status", error, UPDATE_FAILED)); return; }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "application_status",
          target_table: "applications",
          target_id: id,
          details: { status: value },
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <select value={value} onChange={(e) => setValue(e.target.value)} className={field}>
        {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
      </select>
      <Button size="sm" onClick={save} disabled={busy || value === status}>Save</Button>
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so AppStatusControlControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function AppStatusControl(props: React.ComponentProps<typeof AppStatusControlControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Changing status" />;
  return <AppStatusControlControl {...props} />;
}
