import Link from "next/link";
import { IssueCertForm } from "@/components/admin/issue-cert-form";
import { RoleBadge } from "@/components/admin/role-badge";
import { requireStaff } from "@/lib/auth/current-user";
import type { PortalRole } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { InviteMemberForm, MemberRowActions } from "./member-admin-controls";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

// account_status has no CHECK constraint (migration 007); these are the values
// the app writes. "deactivated" is set by deactivateMemberAccount (./actions).
const STATUS_OPTIONS = ["pending", "approved", "rejected", "deactivated"] as const;
const ROLE_OPTIONS = ["member", "admin", "superadmin"] as const;

interface SearchParams {
  q?: string;
  status?: string;
  role?: string;
  page?: string;
}

const STATUS_CLASS: Record<string, string> = {
  approved: "bg-brand/10 text-brand border border-brand/20",
  pending: "bg-accent/15 text-accent border border-accent/30",
  rejected: "bg-surface text-muted border border-line line-through",
  deactivated: "bg-ink/10 text-ink border border-ink/20",
};

const field =
  "h-9 rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/**
 * Split a search box value into safe ilike terms. Everything that has meaning
 * in a PostgREST `or=(…)` filter or a LIKE pattern is dropped, so the value can
 * only ever be matched as text.
 */
function searchTerms(q: string): string[] {
  return q
    .split(/\s+/)
    .map((t) => t.replace(/[%,()*\\"]/g, ""))
    .filter(Boolean)
    .slice(0, 5);
}

function asRole(role: string | null): PortalRole {
  return role === "admin" || role === "superadmin" ? role : "member";
}

function pageHref(sp: { q: string; status: string; role: string }, page: number) {
  const params = new URLSearchParams();
  if (sp.q) params.set("q", sp.q);
  if (sp.status) params.set("status", sp.status);
  if (sp.role) params.set("role", sp.role);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/members?${query}` : "/admin/members";
}

export default async function AdminMembers({
  searchParams,
}: {
  searchParams?: Promise<SearchParams> | SearchParams;
}) {
  // Staff gate in the page itself (not only middleware/layout).
  const viewer = await requireStaff();

  const sp = (await searchParams) ?? {};
  const q = (sp.q ?? "").trim().slice(0, 100);
  const status = (STATUS_OPTIONS as readonly string[]).includes(sp.status ?? "") ? (sp.status as string) : "";
  const role = (ROLE_OPTIONS as readonly string[]).includes(sp.role ?? "") ? (sp.role as string) : "";
  const requestedPage = Math.max(1, Math.floor(Number(sp.page)) || 1);

  const sb = createSupabaseServerClient();

  const buildQuery = (page: number) => {
    let query = sb
      .from("profiles")
      .select("id,first_name,last_name,email,cert_status,account_status,portal_role,created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true });
    // Every word must match the first name, last name or email ("jane doe").
    for (const term of searchTerms(q)) {
      query = query.or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%`);
    }
    if (status) query = query.eq("account_status", status);
    if (role) query = query.eq("portal_role", role);
    return query.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  };

  let page = requestedPage;
  let { data, count, error } = await buildQuery(page);
  const total = count ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // A page past the end (stale link, or the list shrank): show the last page.
  if (page > pageCount) {
    page = pageCount;
    ({ data, error } = await buildQuery(page));
  }
  const rows = (data ?? []) as any[];

  // Cert-issuing dropdown should reflect every member, not the filtered view.
  const { data: allProfiles } = await sb
    .from("profiles")
    .select("id,first_name,last_name,email")
    .order("created_at", { ascending: false });

  const memberOptions = (allProfiles ?? []).map((p: any) => ({
    id: p.id as string,
    label: [
      [p.first_name, p.last_name].filter(Boolean).join(" ") || null,
      p.email ? `(${p.email})` : null,
    ]
      .filter(Boolean)
      .join(" "),
  }));

  const filters = { q, status, role };
  const hasFilters = Boolean(q || status || role);
  const first = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(total, page * PAGE_SIZE);

  return (
    <>
      <h1 className="text-2xl font-bold">Members</h1>
      <p className="mb-6 text-muted">
        Directory of all member accounts. Search, filter, open a member, approve or
        deactivate an account{viewer.isSuperadmin ? ", and grant or revoke staff access" : ""}.
      </p>

      <details className="mb-8">
        <summary className="cursor-pointer text-lg font-semibold">Invite a new member</summary>
        <div className="mt-3">
          <InviteMemberForm />
        </div>
      </details>

      <h2 className="mb-3 text-lg font-semibold">Issue a certification</h2>
      <div className="mb-8">
        <IssueCertForm members={memberOptions} />
      </div>

      <h2 className="mb-3 text-lg font-semibold">Member directory</h2>
      <form method="get" action="/admin/members" className="mb-4 flex flex-wrap items-center gap-2" role="search">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search by name or email…"
          aria-label="Search members"
          className={`${field} min-w-[14rem] flex-1`}
        />
        <select name="status" defaultValue={status} aria-label="Filter by account status" className={field}>
          <option value="">All statuses</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s} className="capitalize">
              {s.charAt(0).toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
        <select name="role" defaultValue={role} aria-label="Filter by role" className={field}>
          <option value="">All roles</option>
          {ROLE_OPTIONS.map((r) => (
            <option key={r} value={r}>
              {r.charAt(0).toUpperCase() + r.slice(1)}
            </option>
          ))}
        </select>
        <button type="submit" className="h-9 rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-600">
          Search
        </button>
        {hasFilters && (
          <Link href="/admin/members" className="text-sm font-semibold text-brand hover:text-brand-600">
            Clear
          </Link>
        )}
      </form>

      {error ? (
        <div role="alert" className="rounded-xl border border-line bg-surface px-5 py-8 text-center text-sm text-red-600">
          The member list could not be loaded. Try again, or narrow the search.
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-5 py-12 text-center">
          <p className="text-sm font-medium">No members match your filters.</p>
          <p className="mt-1 text-sm text-muted">Try a different search term or clear the filters above.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Email</th>
                <th className="px-5 py-3">Cert status</th>
                <th className="px-5 py-3">Account</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">Manage</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const name = [m.first_name, m.last_name].filter(Boolean).join(" ") || m.email || "View member";
                const acct = (m.account_status as string | null) ?? null;
                return (
                  <tr key={m.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3 font-semibold">
                      <Link href={`/admin/members/${m.id}`} className="text-brand hover:text-brand-600 hover:underline">
                        {name}
                      </Link>
                    </td>
                    <td className="px-5 py-3 text-muted">{m.email ?? "—"}</td>
                    <td className="px-5 py-3 capitalize text-muted">{(m.cert_status ?? "—").replace(/_/g, " ")}</td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize leading-none ${
                          STATUS_CLASS[(acct ?? "").toLowerCase()] ?? "bg-surface text-muted border border-line"
                        }`}
                      >
                        {acct ? acct.replace(/_/g, " ") : "—"}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <RoleBadge role={asRole(m.portal_role ?? null)} />
                    </td>
                    <td className="px-5 py-3">
                      <MemberRowActions
                        id={m.id}
                        name={name}
                        accountStatus={acct}
                        role={m.portal_role ?? null}
                        canManageRoles={viewer.isSuperadmin}
                        isSelf={m.id === viewer.userId}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm" aria-label="Member list pages">
        <span className="text-muted">
          {total === 0 ? "0 members" : `Showing ${first}–${last} of ${total} member${total === 1 ? "" : "s"}`}
        </span>
        <span className="flex items-center gap-3">
          {page > 1 ? (
            <Link href={pageHref(filters, page - 1)} className="font-semibold text-brand hover:text-brand-600">
              ← Previous
            </Link>
          ) : (
            <span className="text-muted/60">← Previous</span>
          )}
          <span className="text-muted">
            Page {page} of {pageCount}
          </span>
          {page < pageCount ? (
            <Link href={pageHref(filters, page + 1)} className="font-semibold text-brand hover:text-brand-600">
              Next →
            </Link>
          ) : (
            <span className="text-muted/60">Next →</span>
          )}
        </span>
      </nav>
    </>
  );
}
