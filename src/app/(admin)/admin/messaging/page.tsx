import { requireStaff } from "@/lib/auth/current-user";
import { SendMessageForm, type MemberOption } from "@/components/admin/send-message-form";
import { AdminMessaging, type AdminMessage, type ThreadMember } from "@/components/admin/admin-messaging";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MESSAGE_LIMIT = 1000;

type Sb = ReturnType<typeof createSupabaseServerClient>;

/** Every profile, paged past PostgREST's 1,000-row cap so the picker is complete. */
async function allProfiles(sb: Sb): Promise<any[]> {
  const all: any[] = [];
  const PAGE = 1000;
  for (let from = 0; from < 20_000; from += PAGE) {
    const { data, error } = await sb
      .from("profiles")
      .select("id,first_name,last_name,email")
      .order("first_name", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error || !data) break;
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
}

export default async function AdminMessagingPage() {
  await requireStaff();
  const sb = createSupabaseServerClient();

  // Newest messages first, capped: PostgREST returns at most 1,000 rows per
  // request, and the old oldest-first query silently dropped the NEWEST
  // messages once the table grew past that. The thread list sorts them itself.
  const [profiles, { data: messages, error: messagesError }, unreadCount] = await Promise.all([
    allProfiles(sb),
    sb.from("messages").select("*").order("created_at", { ascending: false }).limit(MESSAGE_LIMIT),
    sb.from("messages").select("*", { count: "exact", head: true }).eq("sender_role", "member").eq("is_read", false),
  ]);

  const memberOptions: MemberOption[] = (profiles ?? []).map((p: any) => ({
    id: p.id,
    label: ([p.first_name, p.last_name].filter(Boolean).join(" ") || p.email) + ` (${p.email})`,
  }));

  const threadMembers: ThreadMember[] = (profiles ?? []).map((p: any) => ({
    id: p.id,
    name: [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "Unknown member",
    email: p.email ?? null,
  }));

  const allMessages = (messages ?? []) as AdminMessage[];
  const totalUnread = unreadCount.count ?? allMessages.filter((m) => m.sender_role === "member" && !m.is_read).length;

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
      <div className="mb-10">
        <SendMessageForm members={memberOptions} />
      </div>

      <h2 className="mb-3 text-lg font-semibold">All threads</h2>
      {messagesError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Could not load messages: {messagesError.message}</p>
      )}
      {allMessages.length >= MESSAGE_LIMIT && (
        <p className="mb-3 text-sm text-muted">
          Showing threads from the {MESSAGE_LIMIT.toLocaleString()} most recent messages. Older conversation history is on each member&apos;s page.
        </p>
      )}
      <AdminMessaging initialMessages={allMessages} members={threadMembers} />
    </>
  );
}
