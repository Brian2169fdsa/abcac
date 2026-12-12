import { PortalShell } from "@/components/portal/portal-shell";
import { ChangeRequestWidget } from "@/components/change-request/change-request-widget";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole, isStaffRole } from "@/lib/auth/roles";
import { optionalUserId } from "@/lib/auth/current-user";
import { fetchNotifications, fetchUnreadCount, type Notification } from "@/lib/notifications";
import {
  accountApprovalState,
  approvalRequired,
  describeAccountApproval,
  type AccountApprovalNotice,
} from "@/lib/account-approval";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // Auth is enforced by middleware (redirects unauthenticated users to /login).
  // Here we read the member's name + unread message/notification counts to
  // populate the portal top bar. Failures degrade gracefully to defaults.
  let memberName = "Member";
  let messageCount = 0;
  let isAdmin = false;
  // The pop-out is for the people running the portal, not for members. A member
  // who opened it would compose a request and then be refused by the API, which
  // is a worse experience than never being offered it — so the decision is made
  // here, where the role is already known, and the API refuses independently.
  let canRequestChanges = false;
  let notificationCount = 0;
  let notifications: Notification[] = [];
  let restricted = false;
  let approval: AccountApprovalNotice | null = null;

  try {
    // The middleware already validated the session; read the id from its header
    // rather than calling getUser() here (avoids a per-request token refresh).
    const userId = optionalUserId();
    const supabase = createSupabaseServerClient();

    if (userId) {
      const [{ data: profile }, { count }, unread, recent] = await Promise.all([
        supabase
          .from("profiles")
          .select("first_name,last_name,portal_role,account_status,account_submitted_at,account_review_notes")
          .eq("id", userId)
          .maybeSingle(),
        supabase
          .from("messages")
          .select("*", { count: "exact", head: true })
          .eq("member_id", userId)
          .eq("is_read", false)
          // Only staff-authored messages count as unread for the member; their
          // own outbound messages stay is_read=false until staff open them.
          .neq("sender_role", "member"),
        fetchUnreadCount(supabase),
        fetchNotifications(supabase, { limit: 8 }),
      ]);

      const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
      if (name) memberName = name;
      messageCount = count ?? 0;
      const portalRole = (profile as { portal_role?: string | null } | null)?.portal_role;
      isAdmin = isAdminRole(portalRole);
      canRequestChanges = isStaffRole(portalRole);
      // Pending accounts (approval gate on) get a minimal shell: the full sidebar
      // would only bounce them back to onboarding on every click. The same state
      // drives the banner that tells the member where their registration stands —
      // one rule, in @/lib/account-approval, shared with the middleware gate.
      const gateOn = !isAdmin && approvalRequired(process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED);
      const state = accountApprovalState(profile, { approvalRequired: gateOn });
      restricted = state !== "approved";
      approval = describeAccountApproval(state, {
        reviewNotes: (profile as { account_review_notes?: string | null } | null)?.account_review_notes ?? null,
      });
      notificationCount = unread;
      notifications = recent;
    }
  } catch {
    // Render with defaults if Supabase is unavailable.
  }

  return (
    <PortalShell
      memberName={memberName}
      messageCount={messageCount}
      isAdmin={isAdmin}
      restricted={restricted}
      approval={approval}
      notificationCount={notificationCount}
      notifications={notifications}
    >
      {children}
      {canRequestChanges ? <ChangeRequestWidget /> : null}
    </PortalShell>
  );
}
