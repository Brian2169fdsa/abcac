"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { approveMemberAccount, rejectMemberAccount } from "@/app/(admin)/admin/members/actions";

// Approve / reject a member account that is awaiting review (Account Approvals
// queue and the member page). Both buttons call ADMIN-GATED server actions that
// re-check the caller's role, refuse an account that is no longer pending,
// activate the member's self-reported certifications on approval, email the
// member once, and write the admin_audit_log row — nothing is written from the
// browser.

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "Your account is not authorized to review member accounts.",
  not_found: "This member no longer exists.",
  bad_request: "That request was not valid. Refresh the page and try again.",
  already_decided: "This account was already reviewed (possibly by another staff member). The page has been refreshed.",
};

type Result = { ok: true; message?: string } | { ok: false; error: string; message?: string };

export function AccountApprovalActions({ memberId }: { memberId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(action: () => Promise<Result>, failed: string) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await action();
      if (!res.ok) {
        const text = res.message ?? ERRORS[res.error] ?? `${failed}: ${res.error}`;
        // The refresh below removes an already-reviewed account from the queue
        // (and this component with it), so that message cannot be shown inline.
        if (res.error === "already_decided" || res.error === "not_found") window.alert(text);
        else setNotice(text);
      } else if (res.message) {
        // Saved, with something staff still need to do (e.g. activate the
        // credentials by hand). The row is about to leave the queue: alert.
        window.alert(res.message);
      }
      router.refresh();
    } catch {
      setNotice(`${failed}. Check your connection and try again.`);
    } finally {
      setBusy(false);
    }
  }

  function approve() {
    void run(() => approveMemberAccount(memberId, { expectStatus: "pending" }), "Approve failed");
  }

  function reject() {
    const entered = window.prompt("What needs to change before approval? (shared with the member). Cancel to go back:");
    if (entered === null) return; // Cancel must not reject the account.
    void run(() => rejectMemberAccount(memberId, entered.trim()), "Reject failed");
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <Button size="sm" onClick={approve} disabled={busy}>Approve</Button>
        <Button size="sm" variant="outline" onClick={reject} disabled={busy}>Reject</Button>
      </div>
      {notice && <p role="alert" className="max-w-xs text-xs text-red-600">{notice}</p>}
    </div>
  );
}
