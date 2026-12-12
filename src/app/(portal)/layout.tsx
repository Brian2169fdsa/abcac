import { PortalShell } from "@/components/portal/portal-shell";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { optionalUserId } from "@/lib/auth/current-user";
import { readNotifications, readUnreadCount, type Notification } from "@/lib/notifications";
import { countUnreadForMember } from "@/lib/application-threads-server";
import { logAndMask, MEMBER_READ_ERROR } from "@/lib/member-safe-error";
import {
  accountApprovalState,
  approvalRequired,
  approvalRestrictsNavigation,
  describeAccountApproval,
  type AccountApprovalNotice,
} from "@/lib/account-approval";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  // Auth is enforced by middleware (redirects unauthenticated users to /login).
  // Here we read the member's name + unread message/notification counts to
  // populate the portal top bar. Failures degrade gracefully to defaults.
  //
  // ── A FAILED READ IS NOT A FACT ABOUT THE MEMBER'S ACCOUNT ────────────────
  //
  // Every portal page renders inside this layout, so a read that fails here
  // fails on all of them at once. supabase-js RESOLVES a failed query as
  // `{ data: null, error }` and throws nothing: the `catch` at the end of this
  // function never sees one, and `const { data: profile }` discarded the error
  // entirely. The profile read is the one that mattered — a `null` profile sent
  // into accountApprovalState() came back "approved", so `restricted` was false
  // and `approval` was null, and a member whose registration was pending,
  // rejected or on hold was shown the full sidebar and no status banner at all:
  // the one piece of chrome that tells them where their registration stands
  // vanished exactly when the portal could not answer. Each read below now
  // binds `error`, and the profile failure travels as its own state rather than
  // being flattened into a status value.
  let memberName = "Member";
  let messageCount = 0;
  let isAdmin = false;
  let notificationCount = 0;
  let notifications: Notification[] = [];
  let notificationsUnavailable = false;
  let restricted = false;
  let approval: AccountApprovalNotice | null = null;
  // `undefined` while nobody has offered a count (a SIGNED-OUT shell), `null`
  // when the count was attempted and could not be had, a number otherwise. The
  // sidebar draws those three states differently; see NavBadge in
  // portal-sidebar.tsx. It is NOT initialised to 0, because 0 is a claim — "no
  // replies are waiting" — and this layout has not checked yet.
  //
  // `undefined` USED TO COVER A THROWN FAULT TOO, and that was wrong for a
  // signed-in member: NavBadge draws nothing for `undefined`, so a portal that
  // could not reach Supabase at all looked exactly like a portal with no
  // replies waiting — the same false reassurance the resolved-error path was
  // fixed to stop making. The catch below now reports `null` for a member it
  // was asked about, so the badge shows a dash either way. `seenMember` is what
  // tells the two apart; it must NOT be inferred from `userId`, which is read
  // inside the try and may itself be what threw.
  let applicationThreadUnread: number | null | undefined = undefined;
  let testingThreadUnread: number | null | undefined = undefined;
  let seenMember = false;

  try {
    // The middleware already validated the session; read the id from its header
    // rather than calling getUser() here (avoids a per-request token refresh).
    const userId = optionalUserId();
    // Recorded BEFORE the client is built, because building it is one of the
    // things that can throw: the catch has to know it was serving a signed-in
    // member even when nothing after this line ran.
    seenMember = Boolean(userId);
    const supabase = createSupabaseServerClient();

    if (userId) {
      const [{ data: profile, error: profileError }, { count, error: messagesError }, unread, recent] =
        await Promise.all([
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
          readUnreadCount(supabase),
          readNotifications(supabase, { limit: 8 }),
        ]);

      // Replies on this member's application and exam threads that they have
      // not read yet (migration 076). Its own read, after the batch above, so
      // a failure here cannot take the rest of the chrome down with it.
      //
      // UNLIKE THE MESSAGES BADGE, A FAILURE HERE IS SHOWN. The /account/messages
      // badge above deliberately vanishes on a failed count, because that page
      // reports its own read failure and a member can act on it there. An
      // application thread is different: nothing else in the chrome mentions it,
      // and the member has no list of threads to open — each one lives on its
      // own application. A silently absent badge would be the portal saying the
      // administrator has not replied. A dash says we could not tell.
      //
      // TWO COUNTS, NOT ONE TOTAL. Each badge sits on the page that owns those
      // threads and can clear them: an application thread is opened from
      // Application Status, an exam thread from Exam Registration. A single
      // total would park an exam reply's count on Application Status, where
      // opening the page clears nothing and the badge never goes away.
      const [appUnread, examUnread] = await Promise.all([
        countUnreadForMember(supabase, userId, "application"),
        countUnreadForMember(supabase, userId, "testing_request"),
      ]);
      applicationThreadUnread = appUnread.ok ? appUnread.count : null;
      testingThreadUnread = examUnread.ok ? examUnread.count : null;

      // The real reason for every failure reaches the server log here, once per
      // request; logAndMask hands back only the plain sentence, so no provider
      // text can reach the chrome through these call sites.
      if (profileError) logAndMask("portal/layout:profile", profileError, MEMBER_READ_ERROR);
      // The unread-message badge simply does not appear when the count cannot
      // be read. That is the benign direction of the same blindness and it gets
      // no chrome of its own: /account/messages reports its own read failure,
      // and a badge that announced our outage on every page would say nothing
      // the member can act on. It is logged so staff can see it happened.
      if (messagesError) logAndMask("portal/layout:unread-messages", messagesError, MEMBER_READ_ERROR);

      const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
      if (name) memberName = name;
      messageCount = messagesError ? 0 : count ?? 0;
      const portalRole = (profile as { portal_role?: string | null } | null)?.portal_role;
      // An unreadable profile also means an unreadable role: isAdminRole(undefined)
      // is false, so the admin shortcuts are hidden rather than offered. Failing
      // closed is right for a privileged control and misleads nobody.
      isAdmin = isAdminRole(portalRole);
      // Pending accounts (approval gate on) get a minimal shell: the full sidebar
      // would only bounce them back to onboarding on every click. The same state
      // drives the banner that tells the member where their registration stands —
      // one rule, in @/lib/account-approval, shared with the middleware gate.
      // When the read failed, that rule answers "unknown": navigation stays open
      // (a transient error must not lock an approved member out of their own
      // portal) and the banner says the status could not be loaded, instead of
      // the shell quietly asserting that the account is approved.
      const gateOn = !isAdmin && approvalRequired(process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED);
      const state = accountApprovalState(profile, {
        approvalRequired: gateOn,
        profileReadFailed: Boolean(profileError),
      });
      restricted = approvalRestrictsNavigation(state);
      approval = describeAccountApproval(state, {
        reviewNotes: (profile as { account_review_notes?: string | null } | null)?.account_review_notes ?? null,
      });
      notificationCount = unread.count;
      notifications = recent.rows;
      // The bell's dropdown says "You're all caught up." on an empty list. That
      // is a claim, and a failed read is not evidence for it, so the bell is
      // told which it has. readNotifications/readUnreadCount already logged the
      // reason through logAndMask.
      notificationsUnavailable = unread.failed || recent.failed;
    }
  } catch (error) {
    // Render with defaults if Supabase is unavailable. A failed QUERY does not
    // land here — it is handled above, where its error is bound — but a thrown
    // fault (no Supabase configuration, a transport error) leaves the profile
    // just as unread, so the chrome says the same thing rather than falling
    // back to an unspoken "approved".
    logAndMask("portal/layout", error, MEMBER_READ_ERROR);
    // A thrown fault left the thread counts unknown, not zero. For a signed-in
    // member that is a dash; for a signed-out shell there is nothing to count
    // and nothing to say, so `undefined` stands.
    if (seenMember) {
      applicationThreadUnread = applicationThreadUnread ?? null;
      testingThreadUnread = testingThreadUnread ?? null;
    }
    const state = accountApprovalState(null, {
      approvalRequired: approvalRequired(process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED),
      profileReadFailed: true,
    });
    restricted = approvalRestrictsNavigation(state);
    approval = describeAccountApproval(state);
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
      notificationsUnavailable={notificationsUnavailable}
      applicationThreadUnread={applicationThreadUnread}
      testingThreadUnread={testingThreadUnread}
    >
      {children}
    </PortalShell>
  );
}
