import { requireStaff } from "@/lib/auth/current-user";
import { AnnouncementForm } from "@/components/admin/announcement-form";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata = { title: "Send Announcement" };
export const dynamic = "force-dynamic";

function fmt(d: string | null) {
  return d
    ? new Date(d).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : "—";
}

export default async function AdminAnnouncementsPage() {
  await requireStaff();
  // Past broadcasts, read from the audit entry the send route writes, so staff
  // can see what already went out (and to how many) before sending another.
  const sb = createSupabaseServerClient();
  const { data: history, error } = await sb
    .from("admin_audit_log")
    // `!admin_id`: admin_audit_log also references profiles via approved_by.
    .select("id,created_at,details,profiles!admin_id(first_name,last_name,email)")
    .eq("action", "announcement_broadcast")
    .order("created_at", { ascending: false })
    .limit(20);
  const sent = (history ?? []) as any[];

  return (
    <>
      <h1 className="text-2xl font-bold">Send Announcement</h1>
      <p className="mb-6 text-muted">
        Broadcast a message to every member with an approved account who opted in to the chosen channel. Each recipient gets the
        announcement in their portal Messages inbox, and an email if email delivery is configured. This
        honors the <strong>ABCAC announcements</strong> and <strong>IC&amp;RC updates</strong> preferences
        members set in their account settings.
      </p>
      <AnnouncementForm />

      <h2 className="mb-3 mt-10 text-lg font-semibold">Recently sent</h2>
      {error && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Could not load past announcements: {error.message}</p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Sent</th><th className="px-5 py-3">Subject</th><th className="px-5 py-3">Audience</th>
              <th className="px-5 py-3">Recipients</th><th className="px-5 py-3">Emailed</th><th className="px-5 py-3">Sent by</th>
            </tr>
          </thead>
          <tbody>
            {sent.length === 0 ? (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-muted">No announcements have been sent yet.</td></tr>
            ) : sent.map((row) => {
              const d = (row.details ?? {}) as Record<string, unknown>;
              const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
              const by = [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "—";
              return (
                <tr key={row.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-5 py-3 text-muted">{fmt(row.created_at)}</td>
                  <td className="px-5 py-3 font-semibold">{String(d.subject ?? "—")}</td>
                  <td className="px-5 py-3 text-muted">{String(d.label ?? d.audience ?? "—")}</td>
                  <td className="px-5 py-3 text-muted">{String(d.recipients ?? "—")}</td>
                  <td className="px-5 py-3 text-muted">{String(d.emailed ?? "—")}{Number(d.email_failed) > 0 ? ` (${d.email_failed} failed)` : ""}</td>
                  <td className="px-5 py-3 text-muted">{by}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
