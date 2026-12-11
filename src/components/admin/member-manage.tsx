"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  approveMemberAccount,
  deactivateMemberAccount,
  rejectMemberAccount,
} from "@/app/(admin)/admin/members/actions";
import { changeMemberRole } from "@/app/(admin)/admin/members/[id]/cockpit-actions";

// Account status + role control for a member. Nothing is written from the
// browser: every change goes through a SERVER ACTION that re-checks the
// caller's role itself and writes the audit row with what really happened.
// `canManageRoles` only decides whether the role picker is drawn — changing a
// role is superadmin-only in changeMemberRole regardless.

const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const ROLES = ["member", "admin", "superadmin"];

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to do that.",
  not_found: "That member no longer exists.",
  bad_request: "That change is not valid.",
  cannot_change_self: "You cannot change your own role.",
  cannot_deactivate_self: "You cannot deactivate your own account.",
  revoke_staff_role_first: "This account has a staff role. A superadmin must change the role to Member first.",
  staff_account_protected: "This is a staff account. Only a superadmin can change its account status.",
  account_not_approved: "Approve the account before granting a staff role.",
  reason_required: "A reason is required to deactivate an account.",
};

type Result = { ok: true; message?: string } | { ok: false; error: string; message?: string };

function explain(res: { error: string; message?: string }) {
  return res.message ?? ERRORS[res.error] ?? `Failed: ${res.error}`;
}

/** The statuses staff can move an account to from `current` (plus `current` itself). */
function statusOptions(current: string): string[] {
  const out = [current];
  if (current !== "approved") out.push("approved");
  // Only an account awaiting review can be sent back; an approved account is
  // closed by deactivating it (with a reason).
  if (current === "pending") out.push("rejected");
  if (current !== "deactivated") out.push("deactivated");
  return out;
}

export function MemberManage({
  id,
  accountStatus,
  role,
  canManageRoles = false,
}: {
  id: string;
  accountStatus: string | null;
  role: string | null;
  /** UI hint only: the viewer is a superadmin, so the role picker is shown. */
  canManageRoles?: boolean;
}) {
  const router = useRouter();
  const currentStatus = accountStatus ?? "approved";
  const currentRole = role ?? "member";
  const [acct, setAcct] = useState(currentStatus);
  const [r, setR] = useState(currentRole);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // After a save the page re-renders with the real server state: follow it.
  useEffect(() => setAcct(currentStatus), [currentStatus]);
  useEffect(() => setR(currentRole), [currentRole]);

  const statusDirty = acct !== currentStatus;
  const roleDirty = canManageRoles && r !== currentRole;
  const dirty = statusDirty || roleDirty;

  async function changeStatus(): Promise<Result | null> {
    if (acct === "approved") return approveMemberAccount(id);
    if (acct === "rejected") {
      const note = window.prompt("What needs to change before approval? (shared with the member). Cancel to go back:");
      if (note === null) return null;
      return rejectMemberAccount(id, note);
    }
    if (acct === "deactivated") {
      const reason = window.prompt(
        "Deactivate this account? The member will be signed out and unable to sign in until reactivated.\n\nReason (kept in the audit log):",
      );
      if (reason === null) return null;
      if (!reason.trim()) return { ok: false, error: "reason_required" };
      return deactivateMemberAccount(id, reason);
    }
    return { ok: false, error: "bad_request" };
  }

  async function save() {
    setFeedback(null);
    setBusy(true);
    try {
      // Revoking a staff role comes BEFORE a status change (a staff account
      // cannot be deactivated); granting one comes AFTER (only an approved
      // account can be given a staff role).
      const roleFirst = roleDirty && r === "member";
      const steps: Array<"role" | "status"> = [];
      if (roleDirty && roleFirst) steps.push("role");
      if (statusDirty) steps.push("status");
      if (roleDirty && !roleFirst) steps.push("role");

      const done: string[] = [];
      const notes: string[] = [];
      for (const step of steps) {
        const res: Result | null = step === "role" ? await changeMemberRole(id, r) : await changeStatus();
        if (res === null) {
          // Staff cancelled the prompt: nothing further is attempted.
          if (done.length) setFeedback({ ok: true, text: `Saved ${done.join(" and ")}. The status was not changed.` });
          return;
        }
        if (!res.ok) {
          const saved = done.length ? ` (The ${done.join(" and ")} change was saved.)` : "";
          setFeedback({ ok: false, text: explain(res) + saved });
          return;
        }
        if (res.message) notes.push(res.message);
        done.push(step === "role" ? "role" : "account status");
      }
      setFeedback({ ok: true, text: notes.length ? notes.join(" ") : "Saved." });
    } catch {
      setFeedback({ ok: false, text: "The change could not be saved. Check your connection and try again." });
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  const roleChoices = ROLES.includes(currentRole) ? ROLES : [currentRole, ...ROLES];

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <select value={acct} onChange={(e) => setAcct(e.target.value)} className={field} aria-label="Account status" disabled={busy}>
          {statusOptions(currentStatus).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {canManageRoles && (
          <select value={r} onChange={(e) => setR(e.target.value)} className={field} aria-label="Role" disabled={busy}>
            {roleChoices.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        <Button size="sm" onClick={save} disabled={busy || !dirty}>Save</Button>
      </div>
      {feedback && (
        <p role={feedback.ok ? "status" : "alert"} className={`max-w-xs text-right text-xs ${feedback.ok ? "text-muted" : "text-red-600"}`}>
          {feedback.text}
        </p>
      )}
    </div>
  );
}
