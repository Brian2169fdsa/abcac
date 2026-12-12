"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { ADMIN_WRITE_MISSED, writeLanded } from "@/lib/scoped-write";
import { sendApprovalCredentialsEmail } from "@/app/(admin)/admin/approvals/approve-account";

const APPROVE_FAILED = "This account could not be approved. Please try again, and contact ABCAC if it keeps happening.";
const REJECT_FAILED = "This account could not be rejected. Please try again, and contact ABCAC if it keeps happening.";

// Approve/reject a new member account. On approval, the member's self-reported
// certifications are activated, and the member is emailed via admin-notify.
function AccountApprovalActionsControl({ memberId }: { memberId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function notify(subject: string, message: string) {
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { session } } = await supabase.auth.getSession();
      await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/admin-notify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
        body: JSON.stringify({ member_id: memberId, subject, message }),
      });
    } catch { /* best-effort */ }
  }

  async function approve() {
    setBusy(true);
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: approved, error } = await supabase.from("profiles")
        .update({ account_status: "approved", account_reviewed_at: new Date().toISOString(), account_review_notes: null })
        .eq("id", memberId)
        .select("id");
      if (error) { setNotice(logAndMask("admin-approve-account", error, APPROVE_FAILED)); return; }
      // The wrapper below keeps this control away from the read-only tier, but
      // an RLS refusal is still the shape this write fails in: zero rows, no
      // error. Stopping here is what keeps a member from being emailed a
      // welcome and their credentials for an account that is still pending.
      if (!writeLanded(approved)) { setNotice(ADMIN_WRITE_MISSED); return; }
      // Activating the self-reported certifications is NOT row-count checked:
      // a member with nothing pending matches zero rows as a matter of course.
      await supabase.from("certifications").update({ status: "active" }).eq("member_id", memberId).eq("status", "pending");
      notify("Your ABCAC account is approved", "Welcome! Your member portal account has been approved. You can now sign in and access the full portal.");
      // Send the credentials email (admin-gated server action; fetches the
      // member's email server-side and emails inline via Resend, no-op without a
      // key). Best-effort — the approval is already committed above.
      try { await sendApprovalCredentialsEmail(memberId); } catch { /* best-effort */ }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "account_approved",
          target_table: "profiles",
          target_id: memberId,
          details: null,
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function reject() {
    const note = window.prompt("What needs to change before approval? (shared with the member)") ?? "";
    setBusy(true);
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: rejected, error } = await supabase.from("profiles")
        .update({ account_status: "rejected", account_reviewed_at: new Date().toISOString(), account_review_notes: note || null })
        .eq("id", memberId)
        .select("id");
      if (error) { setNotice(logAndMask("admin-reject-account", error, REJECT_FAILED)); return; }
      if (!writeLanded(rejected)) { setNotice(ADMIN_WRITE_MISSED); return; }
      notify("Your ABCAC account needs changes", "Your registration needs updates before approval." + (note ? " Note: " + note : "") + " Please sign in to update and resubmit.");
      try {
        const { data: { user } } = await supabase.auth.getUser();
        await supabase.from("admin_audit_log").insert({
          admin_id: user?.id,
          action: "account_rejected",
          target_table: "profiles",
          target_id: memberId,
          details: { note },
        });
      } catch { /* best-effort */ }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Button size="sm" onClick={approve} disabled={busy}>Approve</Button>
        <Button size="sm" variant="outline" onClick={reject} disabled={busy}>Reject</Button>
      </div>
      {notice && <p className="text-xs text-red-600">{notice}</p>}
    </div>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so AccountApprovalActionsControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function AccountApprovalActions(props: React.ComponentProps<typeof AccountApprovalActionsControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Approving accounts" />;
  return <AccountApprovalActionsControl {...props} />;
}
