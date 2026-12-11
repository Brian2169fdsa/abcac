import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface AuditProfile {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

interface AuditRow {
  id: string;
  admin_id: string | null;
  action: string | null;
  target_table: string | null;
  target_id: string | null;
  details: Record<string, unknown> | null;
  created_at: string | null;
  profiles: AuditProfile | AuditProfile[] | null;
}

function fmt(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getProfile(profiles: AuditProfile | AuditProfile[] | null): AuditProfile | null {
  if (!profiles) return null;
  if (Array.isArray(profiles)) return profiles[0] ?? null;
  return profiles;
}

function adminLabel(profiles: AuditProfile | AuditProfile[] | null): string {
  const p = getProfile(profiles);
  if (!p) return "—";
  const name = [p.first_name, p.last_name].filter(Boolean).join(" ");
  if (name && p.email) return `${name} (${p.email})`;
  return name || p.email || "—";
}

function targetLabel(row: AuditRow): string {
  const parts: string[] = [];
  if (row.target_table) parts.push(row.target_table);
  if (row.target_id) parts.push(row.target_id.slice(0, 8) + "…");
  return parts.join(" / ") || "—";
}

function detailsLabel(details: Record<string, unknown> | null): string {
  if (!details) return "—";
  const str = JSON.stringify(details);
  return str.length > 120 ? str.slice(0, 117) + "…" : str;
}

const PAGE_SIZE = 100;

/** The member a row is about, when the row says so (for a link to their record). */
function memberIdOf(row: AuditRow): string | null {
  if (row.target_table === "profiles" && row.target_id) return row.target_id;
  const fromDetails = row.details?.member_id;
  return typeof fromDetails === "string" && fromDetails ? fromDetails : null;
}

function pageHref(page: number, action: string) {
  const params = new URLSearchParams();
  if (action) params.set("action", action);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/admin/audit?${qs}` : "/admin/audit";
}

export default async function AdminAuditPage({ searchParams }: { searchParams?: { page?: string; action?: string } }) {
  await requireStaff();
  const sb = createSupabaseServerClient();
  const page = Math.max(1, Math.floor(Number(searchParams?.page)) || 1);
  // Letters, digits, _ and - only: the term is used in an ilike pattern.
  const action = (searchParams?.action ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60);
  const from = (page - 1) * PAGE_SIZE;

  let query = sb
    .from("admin_audit_log")
    // `!admin_id`: the table also references profiles via approved_by
    // (migration 032), so an un-hinted embed is ambiguous to PostgREST.
    .select("*, profiles!admin_id(first_name,last_name,email)", { count: "exact" })
    .order("created_at", { ascending: false })
    .range(from, from + PAGE_SIZE - 1);
  if (action) query = query.ilike("action", `%${action}%`);
  const { data, error, count } = await query;

  const rows: AuditRow[] = (data as AuditRow[] | null) ?? [];
  const total = count ?? rows.length;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <h1 className="text-2xl font-bold">Audit Log</h1>
      <p className="mb-4 text-muted">
        Staff and automation actions, newest first. {total.toLocaleString()} {action ? "matching " : ""}
        {total === 1 ? "entry" : "entries"}.
      </p>
      <form action="/admin/audit" method="get" className="mb-4 flex flex-wrap gap-2">
        <input
          name="action"
          defaultValue={action}
          aria-label="Filter by action" placeholder="Filter by action, e.g. verification, message_sent…"
          className="h-11 w-full max-w-md rounded-lg border border-line bg-surface px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        />
        <button type="submit" className="h-11 rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-600">Filter</button>
        {action && <Link href="/admin/audit" className="flex h-11 items-center px-2 text-sm font-semibold text-brand">Clear</Link>}
      </form>
      {error && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">
          Error loading audit log: {error.message}
        </p>
      )}
      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">When</th>
              <th className="px-5 py-3">Admin</th>
              <th className="px-5 py-3">Action</th>
              <th className="px-5 py-3">Target</th>
              <th className="px-5 py-3">Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-5 py-8 text-center text-muted">
                  {action ? "No audit entries match that filter." : "No audit entries yet."}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-5 py-3 text-muted">{fmt(row.created_at)}</td>
                  <td className="px-5 py-3">{adminLabel(row.profiles)}</td>
                  <td className="px-5 py-3 font-semibold">{row.action ?? "—"}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-muted">
                    {targetLabel(row)}
                    {memberIdOf(row) && (
                      <Link href={`/admin/members/${memberIdOf(row)}`} className="ml-2 font-semibold text-brand hover:underline">Member →</Link>
                    )}
                  </td>
                  <td className="max-w-xs truncate px-5 py-3 font-mono text-xs text-muted" title={row.details ? JSON.stringify(row.details) : undefined}>
                    {detailsLabel(row.details)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {lastPage > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm">
          {page > 1 ? <Link href={pageHref(page - 1, action)} className="font-semibold text-brand">← Newer</Link> : <span />}
          <span className="text-muted">Page {page} of {lastPage}</span>
          {page < lastPage ? <Link href={pageHref(page + 1, action)} className="font-semibold text-brand">Older →</Link> : <span />}
        </div>
      )}
    </>
  );
}
