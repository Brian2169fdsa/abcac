import Link from "next/link";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import type { AdminCounts } from "@/components/admin/admin-nav";
import { ChatWidget } from "@/components/assistant/chat-widget";
import { ChangeRequestWidget } from "@/components/change-request/change-request-widget";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isStaffRole, isAdminRole } from "@/lib/auth/roles";
import { AdminCapabilitiesProvider } from "@/components/admin/admin-capabilities";
import { requireUserId } from "@/lib/auth/current-user";

export const metadata = { title: "ABCAC Admin Console" };
export const dynamic = "force-dynamic";

type Sb = ReturnType<typeof createSupabaseServerClient>;

async function countOf(sb: Sb, table: string, build?: (q: any) => any) {
  try {
    let q = sb.from(table).select("*", { count: "exact", head: true });
    if (build) q = build(q);
    const { count } = await q;
    return count ?? 0;
  } catch {
    return 0;
  }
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
  return { approvals, documents, ceus, requests: ncReq + verReq + recReq, testing };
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
      <ChangeRequestWidget />
    </AdminSidebar>
  );
}
