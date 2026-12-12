"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";

const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const ACCOUNT = ["pending", "approved", "rejected"];

/**
 * Inline account-status control on the member list and member detail pages.
 *
 * ── This control no longer changes portal_role ────────────────────────────────
 * It used to carry a second role dropdown that PATCHed `portal_role` straight
 * from the browser. That was a hole in three ways:
 *
 *   • NO CONFIRMATION. Granting admin was one click of a dropdown nobody had to
 *     think about, next to a routine status change.
 *   • IT LIED TO REGULAR ADMINS. `guard_profile_update` (migration 025) lets
 *     only a superadmin change portal_role; for anyone else the trigger
 *     silently resets the column. The PATCH still returned success, so an admin
 *     saw "saved" and believed they had granted access when nothing happened.
 *   • IT BYPASSED THE AUDITED PATH. `changeMemberRole` captures the old→new
 *     transition, refuses self-demotion, and requires an explicit confirmation
 *     for an escalation. None of that applied here.
 *
 * Role changes now go through exactly one route: the superadmin-only
 * RoleManager on the member detail page, backed by `changeMemberRole`. This
 * control keeps the job it does well — moving an account between pending,
 * approved and rejected.
 */
function MemberManageControl({ id, accountStatus }: { id: string; accountStatus: string | null }) {
  const router = useRouter();
  const [acct, setAcct] = useState(accountStatus ?? "approved");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = acct !== (accountStatus ?? "approved");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error: saveError } = await supabase.from("profiles")
        .update({ account_status: acct, account_reviewed_at: new Date().toISOString() })
        .eq("id", id);
      if (saveError) {
        // The Postgres detail goes to the console, not onto the page.
        setError(
          logAndMask(
            "member-manage",
            saveError,
            "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.",
          ),
        );
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "member_update",
          target_table: "profiles",
          target_id: id,
          details: { account_status: acct },
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <select value={acct} onChange={(e) => setAcct(e.target.value)} className={field} aria-label="Account status">
          {ACCOUNT.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <Button size="sm" onClick={save} disabled={busy || !dirty}>Save</Button>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so MemberManageControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function MemberManage(props: React.ComponentProps<typeof MemberManageControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Changing account status" />;
  return <MemberManageControl {...props} />;
}
