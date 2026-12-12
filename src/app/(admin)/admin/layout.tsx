import Link from "next/link";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import type { AdminCounts } from "@/components/admin/admin-nav";
import { ChatWidget } from "@/components/assistant/chat-widget";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isStaffRole, isAdminRole } from "@/lib/auth/roles";
import { AdminCapabilitiesProvider } from "@/components/admin/admin-capabilities";
import { requireUserId } from "@/lib/auth/current-user";
import { countUnreadForAdmin } from "@/lib/application-threads-server";
import { ADMIN_LOAD_ERROR } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";

export const metadata = { title: "ABCAC Admin Console" };
export const dynamic = "force-dynamic";

type Sb = ReturnType<typeof createSupabaseServerClient>;

/**
 * One queue count, or `null` when it could not be read.
 *
 * IT USED TO RETURN 0 FOR A FAILURE, and that was the bug. supabase-js
 * RESOLVES a failed query — it hands back `{ count: null, error }` and throws
 * nothing, so the `catch` never fired and `count ?? 0` turned every read
 * failure into "this queue is empty". Staff then saw no badge on Account
 * Approvals and could not tell whether nobody was waiting or whether the count
 * had failed; those are exactly the two states a queue badge exists to
 * separate. The error is bound and logged, and `null` travels to the badge,
 * which draws a dash.
 *
 * The `try` stays for a THROWN fault (no Supabase configuration, a transport
 * error), which is a different failure from a resolved query error.
 */
async function countOf(sb: Sb, table: string, build?: (q: any) => any): Promise<number | null> {
  try {
    let q = sb.from(table).select("*", { count: "exact", head: true });
    if (build) q = build(q);
    const { count, error } = await q;
    if (error) {
      logAndMask(`admin/layout:count:${table}`, error, ADMIN_LOAD_ERROR);
      return null;
    }
    return count ?? 0;
  } catch (error) {
    logAndMask(`admin/layout:count:${table}`, error, ADMIN_LOAD_ERROR);
    return null;
  }
}

/**
 * The three request queues add up into one badge, so one failed count must not
 * be absorbed by two that succeeded: 0 + 0 + null would read as 0 and hide the
 * failure. If any of the three could not be read, the badge says so.
 */
function sumOrNull(parts: (number | null)[]): number | null {
  if (parts.some((p) => p === null)) return null;
  return parts.reduce<number>((total, part) => total + (part ?? 0), 0);
}

async function queueCounts(sb: Sb): Promise<AdminCounts> {
  const [approvals, documents, ceus, ncReq, verReq, recReq, testing] = await Promise.all([
    countOf(sb, "profiles", (q) => q.eq("account_status", "pending").not("account_submitted_at", "is", null)),
    countOf(sb, "documents", (q) => q.eq("status", "pending")),
    countOf(sb, "ceu_records", (q) => q.eq("status", "pending")),
    countOf(sb, "name_change_requests", (q) => q.eq("status", "pending")),
    countOf(sb, "verification_requests", (q) => q.eq("status", "pending")),
    countOf(sb, "reciprocity_requests", (q) => q.eq("status", "pending")),
    countOf(sb, "testing_requests", (q) => q.in("status", ["paid", "processing", "on_hold"])),
  ]);
  const messages = await countUnreadForAdmin(sb);
  return {
    approvals,
    documents,
    ceus,
    requests: sumOrNull([ncReq, verReq, recReq]),
    testing,
    messages: messages.ok ? messages.count : null,
  };
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // Middleware already validated the session and forwarded the user id; read it
  // from the header instead of calling getUser() (which would risk a token
  // refresh this Server Component can't persist). requireUserId redirects to
  // /login if somehow absent — never dereferences a null user.
  const userId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const { data: profile } = await supabase.from("profiles").select("portal_role,first_name,last_name").eq("id", userId).maybeSingle();

  if (!profile || !isStaffRole(profile.portal_role)) {
    return (
      <div className="mx-auto max-w-md px-5 py-24 text-center">
        <h1>Not authorized</h1>
        <p className="mt-3 text-muted">This area is for ABCAC staff. If you believe this is an error, contact ABCAC.</p>
        <Link href="/account" className="mt-6 inline-block font-semibold text-brand hover:text-brand-600">Go to your account →</Link>
      </div>
    );
  }

  const name = [profile.first_name, profile.last_name].filter(Boolean).join(" ") || "Admin";
  const counts = await queueCounts(supabase);

  // The limited-staff tier reads the console but holds SELECT-only RLS policies,
  // so the write controls are not drawn for it. The database is the boundary;
  // this stops the UI offering actions that would quietly do nothing.
  const canWrite = isAdminRole(profile.portal_role);

  return (
    <AdminSidebar name={name} counts={counts}>
      <AdminCapabilitiesProvider canWrite={canWrite}>
        {!canWrite && (
          <div className="mb-6 rounded-xl border border-info/30 bg-info/5 px-5 py-3 text-sm text-ink">
            <span className="font-semibold">Read-only access.</span> You can review everything here, but not change it. Ask an administrator if you need to act on something.
          </div>
        )}
        {children}
      </AdminCapabilitiesProvider>
      <ChatWidget surface="admin" />
    </AdminSidebar>
  );
}
