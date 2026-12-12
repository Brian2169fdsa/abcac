import { SendMessageForm, type MemberOption } from "@/components/admin/send-message-form";
import { AdminMessaging, type AdminMessage, type ThreadMember } from "@/components/admin/admin-messaging";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { memberPickerOptions } from "@/lib/member-picker";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";

/**
 * Messages per page. Threads are built from this window, so it is wider than a
 * table's page: a thread wants its recent history, not one row. It is still a
 * number this page chose, which is the whole point — PostgREST's own ceiling
 * would have chosen one silently.
 */
const MESSAGE_PAGE_SIZE = 200;

export default async function AdminMessagingPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const page = adminListPage(sp.page);
  const { from, to } = adminListRange(page, MESSAGE_PAGE_SIZE);

  const sb = createSupabaseServerClient();

  const [profileResult, messageResult, unreadResult] = await Promise.all([
    // Roster-sized (288 rows) and needed whole — every member must be
    // choosable in the picker and nameable in a thread — so this is bounded by
    // the roster rather than by a page. Ordered, with `id` as the tiebreaker.
    sb.from("profiles").select("id,first_name,last_name,email").order("first_name", { ascending: true }).order("id", { ascending: true }),
    // `messages` grows by one row per message sent in either direction, for
    // ever, and this asked for all of them ASCENDING — so the prefix PostgREST
    // returns once the table passes the row ceiling is the OLDEST messages, and
    // the threads staff actually need would be the ones missing, with the page
    // saying nothing. Read newest-first in a bounded window and turned back to
    // ascending below, which is the order the thread view wants.
    sb.from("messages").select("*", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to),
    // The unread badge is a statement about the whole table, so it is counted
    // in the database rather than over the window — a count taken from one page
    // of messages would under-report the moment there is a second page.
    sb.from("messages").select("id", { count: "exact", head: true }).eq("sender_role", "member").not("is_read", "is", true),
  ]);

  const profiles = (profileResult.data as any[] | null) ?? [];
  const membersError = profileResult.error
    ? logAndMask("admin/messaging:members", profileResult.error, ADMIN_LOAD_ERROR)
    : null;

  // One label rule for every admin member picker (@/lib/member-picker).
  const memberOptions: MemberOption[] = memberPickerOptions(profiles);

  const threadMembers: ThreadMember[] = profiles.map((p: any) => ({
    id: p.id,
    name: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "Unknown member",
    email: p.email ?? null,
  }));

  const list = adminListWindow<AdminMessage>(messageResult, {
    page,
    pageSize: MESSAGE_PAGE_SIZE,
    context: "admin/messaging:list",
  });
  const allMessages = list.rows.slice().reverse();
  const totalUnread = unreadResult.error
    ? allMessages.filter((m) => m.sender_role === "member" && !m.is_read).length
    : unreadResult.count ?? 0;
  if (unreadResult.error) logAndMask("admin/messaging:unread-count", unreadResult.error, ADMIN_LOAD_ERROR);

  return (
    <>
      <h1 className="text-2xl font-bold">Messaging</h1>
      <p className="mb-6 text-muted">
        Two-way member messaging. Member replies appear below as threads; open a thread to read and reply.
        {totalUnread > 0 && (
          <span className="ml-2 rounded-full bg-brand px-2 py-0.5 text-xs font-semibold text-white">
            {totalUnread} unread
          </span>
        )}
      </p>

      <h2 className="mb-3 text-lg font-semibold">Compose new message</h2>
      {membersError && (
        <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{membersError}</p>
      )}
      <div className="mb-10">
        <SendMessageForm members={memberOptions} />
      </div>

      <h2 className="mb-3 text-lg font-semibold">Recent threads</h2>
      {list.loadError ? (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">{list.loadError}</p>
      ) : (
        <>
          <AdminMessaging initialMessages={allMessages} members={threadMembers} />
          {/* The threads above are built from this window of messages, so the
              window has to say what it is: a page of the most recent messages,
              not every message there has ever been. */}
          <AdminListPager
            list={list}
            noun="message"
            prevHref={page > 1 ? adminListHref("/admin/messaging", sp, "page", page - 1) : null}
            nextHref={page < list.lastPage ? adminListHref("/admin/messaging", sp, "page", page + 1) : null}
          />
        </>
      )}
    </>
  );
}
