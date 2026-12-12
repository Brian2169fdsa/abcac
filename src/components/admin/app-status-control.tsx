"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { applicationStatusNotification, ensureNotification } from "@/lib/notification-events";
import { Button } from "@/components/ui/button";

const STATUSES = ["submitted", "under_review", "approved", "rejected"];
const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Set an application's status.
//
// Migration 005's tr_status_application only calls notify_events(), which posts
// to an Edge Function and no-ops while the Vault secrets are unset — it writes
// no in-app notification. So after the status write lands we ensure the member's
// notification ourselves; ensureNotification() is idempotent inside a short
// window, so a double-clicked Save cannot produce two.
export function AppStatusControl({
  id,
  status,
  memberId,
  appType,
}: {
  id: string;
  status: string | null;
  /** Who to notify, and what to call the application, in that notification. */
  memberId?: string | null;
  appType?: string | null;
}) {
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
      if (error) { alert("Update failed: " + error.message); return; }
      await ensureNotification(
        supabase,
        applicationStatusNotification(value, { member_id: memberId ?? null, app_type: appType ?? null }),
        "admin/applications:notify",
      );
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
