import { IssueCertForm } from "@/components/admin/issue-cert-form";
import { memberPickerOptions } from "@/lib/member-picker";
import { MemberListFilters } from "@/components/admin/member-list-filters";
import { MemberListTable, type MemberRow } from "@/components/admin/member-list-table";
import { adminReadError } from "@/lib/admin-list-window";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface SearchParams {
  q?: string;
  status?: string;
  role?: string;
}

export default async function AdminMembers({
  searchParams,
}: {
  searchParams?: Promise<SearchParams>;
}) {
  const sp = (await searchParams) ?? {};
  const q = (sp.q ?? "").trim();
  const status = (sp.status ?? "").trim();
  const role = (sp.role ?? "").trim();

  const sb = createSupabaseServerClient();
  let query = sb.from("profiles").select("*").order("created_at", { ascending: false });

  if (q) {
    const term = q.replace(/[%,]/g, "");
    query = query.or(
      `first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%`,
    );
  }
  if (status) query = query.eq("account_status", status);
  if (role) query = query.eq("portal_role", role);

  // Bound, not dropped. supabase-js RESOLVES a failed query: `const { data } =
  // await query` threw nothing, discarded the error and left `data` null, so a
  // refused or failed read of `profiles` fell straight into the table's empty
  // state and the directory of 288 members printed "No members match your
  // filters." over a roster it had not been able to read at all. There is no
  // way to tell that apart from a search term that genuinely matched nobody —
  // and the two call for opposite reactions: one is "try another term", the
  // other is "stop, the console cannot see the roster".
  const listResult = await query;
  const listError = adminReadError(listResult, "admin/members:list");
  const rows = listError ? [] : ((listResult.data as any[] | null) ?? []);

  const members: MemberRow[] = rows.map((p: any) => ({
    id: p.id as string,
    first_name: p.first_name ?? null,
    last_name: p.last_name ?? null,
    email: p.email ?? null,
    cert_status: p.cert_status ?? null,
    account_status: p.account_status ?? null,
    portal_role: p.portal_role ?? null,
  }));

  // Cert-issuing dropdown should reflect every member, not the filtered view.
  // Its error is bound separately from the list's: the picker and the table
  // are two reads, and a page that reported only one of them would offer an
  // empty "— Select member —" with nothing to say why nobody can be chosen.
  const pickerResult = await sb
    .from("profiles")
    .select("id,first_name,last_name,email")
    .order("created_at", { ascending: false });
  const pickerError = adminReadError(pickerResult, "admin/members:picker");

  // One label rule for every admin member picker (@/lib/member-picker).
  const memberOptions = memberPickerOptions(
    pickerError ? [] : ((pickerResult.data as any[] | null) ?? []),
  );

  return (
    <>
      <h1 className="text-2xl font-bold">Members</h1>
      <p className="mb-6 text-muted">
        Directory of all member accounts. Search, filter, open a member, or adjust
        account status and role inline.
      </p>

      <h2 className="mb-3 text-lg font-semibold">Issue a certification</h2>
      {pickerError && (
        <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          {pickerError}
        </p>
      )}
      <div className="mb-8">
        <IssueCertForm members={memberOptions} />
      </div>

      <MemberListFilters />
      <MemberListTable members={members} loadError={listError} />
    </>
  );
}
