"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { approveMemberAccount, deactivateMemberAccount, inviteMember } from "./actions";
import { changeMemberRole } from "./[id]/cockpit-actions";

// Staff controls for the member directory. Every control calls a SERVER ACTION
// that re-checks the caller's role itself — the props here (`canManageRoles`,
// `isSelf`) only decide what is drawn, never what is allowed.

const field =
  "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to do that.",
  not_found: "That member no longer exists.",
  already_decided: "This account was already updated by someone else. The list has been refreshed.",
  cannot_change_self: "You cannot change your own role.",
  cannot_deactivate_self: "You cannot deactivate your own account.",
  revoke_staff_role_first: "This account has a staff role. A superadmin must change the role to Member first.",
  account_not_approved: "Approve the account before granting a staff role.",
  reason_required: "A reason is required.",
  invalid_email: "Enter a valid email address.",
  name_required: "First and last name are required.",
  already_exists: "A member with that email already exists.",
  invited_but_not_approved:
    "The invitation was sent, but the account could not be pre-approved. Approve it from the list.",
};

function explain(error: string) {
  return ERRORS[error] ?? `Failed: ${error}`;
}

export function MemberRowActions({
  id,
  name,
  accountStatus,
  role,
  canManageRoles,
  isSelf,
}: {
  id: string;
  name: string;
  accountStatus: string | null;
  role: string | null;
  /** UI hint only: the viewer is a superadmin. */
  canManageRoles: boolean;
  isSelf: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const status = accountStatus ?? "approved";
  const currentRole = role === "admin" || role === "superadmin" ? role : "member";
  const isStaff = currentRole !== "member";

  function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>) {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (!res.ok) setError(explain(res.error));
      router.refresh();
    });
  }

  function onDeactivate() {
    const reason = window.prompt(
      `Deactivate ${name}? They will be signed out and unable to sign in until reactivated.\n\nThe member is not notified automatically. If they should know, contact them yourself.\n\nReason (kept in the audit log):`,
    );
    if (reason === null) return;
    if (!reason.trim()) return setError(ERRORS.reason_required);
    run(() => deactivateMemberAccount(id, reason));
  }

  function onRoleChange(next: string) {
    if (next === currentRole) return;
    const verb = next === "member" ? "Revoke staff access from" : `Grant ${next} access to`;
    if (!window.confirm(`${verb} ${name}?`)) return;
    run(() => changeMemberRole(id, next));
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {status !== "approved" && (
          <Button size="sm" disabled={pending} onClick={() => run(() => approveMemberAccount(id))}>
            {status === "deactivated" ? "Reactivate" : "Approve"}
          </Button>
        )}
        {status !== "deactivated" && !isSelf && !isStaff && (
          <Button size="sm" variant="outline" disabled={pending} onClick={onDeactivate}>
            Deactivate
          </Button>
        )}
        {canManageRoles && !isSelf && (
          <select
            className={field}
            aria-label={`Role for ${name}`}
            value={currentRole}
            disabled={pending}
            onChange={(e) => onRoleChange(e.target.value)}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
            <option value="superadmin">Superadmin</option>
          </select>
        )}
      </div>
      {error && (
        <p role="alert" className="max-w-xs text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

export function InviteMemberForm() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const email = String(data.get("email") ?? "");
    setFeedback(null);
    startTransition(async () => {
      const res = await inviteMember({
        email,
        firstName: String(data.get("firstName") ?? ""),
        lastName: String(data.get("lastName") ?? ""),
        phone: String(data.get("phone") ?? ""),
      });
      if (res.ok) {
        form.reset();
        setFeedback({ ok: true, text: `Invitation sent to ${email.trim()}. The account is approved and ready once they set a password.` });
      } else {
        setFeedback({ ok: false, text: explain(res.error) });
      }
      router.refresh();
    });
  }

  const input =
    "h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

  return (
    <form onSubmit={onSubmit} className="grid gap-3 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2">
      <label className="block text-sm">
        <span className="mb-1 block font-medium">First name</span>
        <input name="firstName" required autoComplete="off" className={input} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Last name</span>
        <input name="lastName" required autoComplete="off" className={input} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Email</span>
        <input name="email" type="email" required autoComplete="off" className={input} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Phone (optional)</span>
        <input name="phone" type="tel" autoComplete="off" className={input} />
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Sending…" : "Send invitation"}
        </Button>
        <p className="text-xs text-muted">
          Creates a member account (never staff) and emails a link to set a password.
        </p>
      </div>
      {feedback && (
        <p role="status" className={`text-sm sm:col-span-2 ${feedback.ok ? "text-success" : "text-red-600"}`}>
          {feedback.text}
        </p>
      )}
    </form>
  );
}
