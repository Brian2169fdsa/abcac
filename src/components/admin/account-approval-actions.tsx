"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { sendApprovalCredentialsEmail } from "@/app/(admin)/admin/approvals/approve-account";

// Approve/reject a new member account. On approval, the member's self-reported
// certifications are activated, and the member is emailed via admin-notify.
export function AccountApprovalActions({ memberId }: { memberId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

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
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.from("profiles")
        .update({ account_status: "approved", account_reviewed_at: new Date().toISOString(), account_review_notes: null })
        .eq("id", memberId);
      if (error) { alert("Approve failed: " + error.message); return; }
      const { error: certError } = await supabase.from("certifications").update({ status: "active" }).eq("member_id", memberId).eq("status", "pending");
      if (certError) {
        // The account IS approved; tell staff the credentials still need activating
        // (member cockpit) instead of failing silently.
        alert("The account was approved, but the member's self-reported certifications could not be activated: " + certError.message + "\nActivate them from the member's page.");
      }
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
    const entered = window.prompt("What needs to change before approval? (shared with the member). Cancel to go back:");
    if (entered === null) return; // Cancel must not reject the account.
    const note = entered.trim();
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.from("profiles")
        .update({ account_status: "rejected", account_reviewed_at: new Date().toISOString(), account_review_notes: note || null })
        .eq("id", memberId);
      if (error) { alert("Reject failed: " + error.message); return; }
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
    <div className="flex gap-2">
      <Button size="sm" onClick={approve} disabled={busy}>Approve</Button>
      <Button size="sm" variant="outline" onClick={reject} disabled={busy}>Reject</Button>
    </div>
  );
}
