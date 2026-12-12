"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { RoleBadge } from "@/components/admin/role-badge";
import {
  roleLabel,
  isPrivilegeEscalation,
  escalationWarning,
  ASSIGNABLE_ROLES,
  type PortalRole,
} from "@/lib/auth/roles";
import { changeMemberRole } from "@/app/(admin)/admin/members/[id]/cockpit-actions";

const field =
  "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/** What each tier may do, shown under the picker so the choice is informed. */
const ROLE_SUMMARY: Record<PortalRole, string> = {
  member: "Their own records only. No access to the admin console.",
  staff: "Can open the admin console and read the queues and member records. Cannot change anything.",
  admin: "Full staff access: edit members, issue credentials, refund payments, approve accounts.",
  superadmin: "Everything an admin can do, plus changing roles and the automation kill switch.",
};

type Feedback = { ok: boolean; text: string } | null;

/**
 * Superadmin-only control to change a member's portal_role. Rendered by the page
 * ONLY when the viewer is a superadmin; the underlying server action re-checks
 * superadmin server-side regardless. Shows the current role with RoleBadge.
 *
 * Handing out write access (admin or superadmin) goes through an explicit
 * confirmation step naming the member and spelling out what the role allows.
 * The confirmation is ALSO required by the server action, which refuses with
 * "confirmation_required" if this component is bypassed — the dialog is the
 * courtesy, the server check is the safety feature. Demotions and the move to
 * limited staff apply immediately: removing access is never slowed down.
 */
export function RoleManager({
  memberId,
  memberName,
  currentRole,
}: {
  memberId: string;
  memberName?: string;
  currentRole: PortalRole;
}) {
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<PortalRole>(currentRole);
  const [confirming, setConfirming] = useState<PortalRole | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const who = memberName?.trim() || "this member";

  function apply(role: PortalRole, confirmEscalation: boolean) {
    startTransition(async () => {
      const res = await changeMemberRole(memberId, role, { confirmEscalation });
      setConfirming(null);
      if (res.ok) {
        setFeedback({ ok: true, text: `Role updated to ${roleLabel(role)}.` });
        return;
      }
      const text =
        res.error === "cannot_change_self"
          ? "You cannot change your own role."
          : res.error === "forbidden"
            ? "Only a superadmin can change roles."
            : res.error === "confirmation_required"
              ? "That change needs to be confirmed first."
              : res.error === "not_found"
                ? "That member no longer exists."
                : "The role could not be updated. Please try again, and contact ABCAC if it keeps happening.";
      setFeedback({ ok: false, text });
    });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFeedback(null);
    if (selected === currentRole) {
      setFeedback({ ok: false, text: "Choose a different role." });
      return;
    }
    // Granting write access pauses for an explicit yes; anything else applies.
    if (isPrivilegeEscalation(currentRole, selected)) {
      setConfirming(selected);
      return;
    }
    apply(selected, false);
  }

  if (confirming) {
    return (
      <div
        role="alertdialog"
        aria-labelledby="role-confirm-heading"
        className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-50 p-5 dark:bg-amber-500/10"
      >
        <h3 id="role-confirm-heading" className="text-sm font-bold text-ink">
          Give {who} {roleLabel(confirming)} access?
        </h3>
        <p className="text-sm leading-6 text-ink">{escalationWarning(confirming)}</p>
        <p className="text-sm leading-6 text-muted">
          They are currently {roleLabel(currentRole)}. You can change this back at any time.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={pending} onClick={() => apply(confirming, true)}>
            {pending ? "Updating…" : `Yes, make ${roleLabel(confirming)}`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setConfirming(null);
              setSelected(currentRole);
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-ink">Portal role</span>
        <RoleBadge role={currentRole} />
      </div>
      {/* Write gate — branch 2 (admin-capabilities.tsx). The RoleBadge above the
          fieldset keeps showing the role the account actually holds. In practice
          the page only mounts this for a superadmin, who can always write, so
          this is belt-and-braces rather than a live case. */}
      <ReadOnlyFieldset action="Changing a portal role">
        <label className="block">
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-muted">
            Change role
          </span>
          <select
            name="role"
            className={field}
            value={selected}
            onChange={(e) => setSelected(e.target.value as PortalRole)}
            disabled={pending}
          >
            {ASSIGNABLE_ROLES.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs leading-5 text-muted">{ROLE_SUMMARY[selected]}</p>
        {feedback && (
          <p className={`text-sm ${feedback.ok ? "text-success" : "text-red-600"}`}>{feedback.text}</p>
        )}
        <Button type="submit" size="sm" disabled={pending || selected === currentRole}>
          {pending ? "Updating…" : "Update role"}
        </Button>
      </ReadOnlyFieldset>
    </form>
  );
}
