"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { ADMIN_WRITE_MISSED, writeLanded } from "@/lib/scoped-write";
import { applicationStatusNotification, ensureNotification } from "@/lib/notification-events";

const UPDATE_FAILED = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

const STATUSES = ["submitted", "under_review", "approved", "rejected"];
const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// Set an application's status.
//
// Migration 005's tr_status_application only calls notify_events(), which posts
// to an Edge Function and no-ops while the Vault secrets are unset — it writes
// no in-app notification. So after the status write lands we ensure the
// member's notification ourselves; ensureNotification() is idempotent inside a
// short window, so a double-clicked Save cannot produce two.
function AppStatusControlControl({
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
      const { data: changed, error } = await supabase.from("applications")
        .update({ status: value, reviewed_at: new Date().toISOString() })
        .eq("id", id)
        .select("id");
      if (error) { alert(logAndMask("admin-app-status", error, UPDATE_FAILED)); return; }
      // Checked before the notification and the audit row: the member must not
      // be told their application moved to a status it never reached.
      if (!writeLanded(changed)) { alert(ADMIN_WRITE_MISSED); return; }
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
