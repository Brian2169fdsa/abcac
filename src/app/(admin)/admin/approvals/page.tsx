import { AccountApprovalActions } from "@/components/admin/account-approval-actions";
import { LinkLegacyRecordButton } from "@/components/admin/link-legacy-record-button";
import {
  describeLegacyMatchBasis,
  legacyRecordFields,
  matchLegacyRecords,
  type LegacyMemberRecord,
} from "@/lib/legacy-members";
import { AdminListPager } from "@/components/admin/admin-list-pager";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatDate as fmt } from "@/lib/format";
import {
  adminListHref,
  adminListPage,
  adminListRange,
  adminListWindow,
} from "@/lib/admin-list-window";

export const dynamic = "force-dynamic";

export default async function AdminApprovals({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = (await searchParams) ?? {};
  const page = adminListPage(sp.page);
  const { from, to } = adminListRange(page);

  const sb = createSupabaseServerClient();
  // Bounded, counted, and its error bound. This read dropped the error, so a
  // refused or failed read printed "No accounts awaiting approval." — which is
  // exactly how a cleared queue looks — to the person whose job is to clear it.
  // The bound is explicit for the same reason it is everywhere else in the
  // console: PostgREST answers an over-large request with a silent prefix, and
  // oldest-first ordering means the prefix it keeps is the longest-waiting
  // signups, so the ones it drops are the newest. `id` is the tiebreaker so the
  // window cannot shuffle between loads.
  const result = await sb
    .from("profiles")
    .select("*, certifications(cert_type,cert_number,status)", { count: "exact" })
    .eq("account_status", "pending")
    .not("account_submitted_at", "is", null)
    .order("account_submitted_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, to);
  const list = adminListWindow<any>(result, { page, context: "admin/approvals:list" });
  const rows = list.rows;

  // Legacy roster matching: does this signup correspond to a historical
  // ABCAC record? (Table may not exist until migration 042 runs — degrade.)
  //
  // This is reference data matched in memory rather than a list on the screen,
  // so it stays whole. The explicit 5000-row bound is kept and now ordered, so
  // that if the roster ever did exceed it the SAME 5000 records would be
  // matched against on every load instead of an arbitrary set that changes
  // between page views. The roster is far smaller than that today.
  let legacyRecords: LegacyMemberRecord[] = [];
  try {
    const { data: legacy } = await sb
      .from("legacy_members")
      .select("id,first_name,last_name,email,cert_type,cert_number,expiration_date,claimed_by")
      .order("id", { ascending: true })
      .limit(5000);
    legacyRecords = (legacy ?? []) as LegacyMemberRecord[];
  } catch { /* migration 042 not applied yet */ }

  return (
    <>
      <h1 className="text-2xl font-bold">Account Approvals</h1>
      <p className="mb-6 text-muted">Review and approve new certificate-holder registrations.</p>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th><th className="px-5 py-3">Email</th><th className="px-5 py-3">Phone</th>
              <th className="px-5 py-3">Certifications</th><th className="px-5 py-3">Submitted</th><th className="px-5 py-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="px-5 py-8 text-center text-muted">{list.loadError ?? "No accounts awaiting approval."}</td></tr>
            ) : rows.map((p: any) => {
              const certs = (p.certifications ?? []).filter((c: any) => c.status === "pending")
                .map((c: any) => `${c.cert_type}${c.cert_number ? ` (${c.cert_number})` : ""}`).join(", ") || "—";
              return (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <td className="px-5 py-3 font-semibold">{[p.first_name, p.last_name].filter(Boolean).join(" ") || "—"}</td>
                  <td className="px-5 py-3 text-muted">{p.email}</td>
                  <td className="px-5 py-3 text-muted">{p.phone ?? "—"}</td>
                  <td className="px-5 py-3 text-muted">
                    <div>{certs}</div>
                    {p.submitted_cert_numbers ? (
                      <div className="mt-1 text-xs">
                        <span className="font-semibold">Self-reported #:</span> {p.submitted_cert_numbers}
                      </div>
                    ) : null}
                    {matchLegacyRecords(legacyRecords, {
                      email: p.email,
                      submittedCertNumbers: p.submitted_cert_numbers,
                      firstName: p.first_name,
                      lastName: p.last_name,
                    })
                      .slice(0, 3)
                      .map((match) => {
                        const fields = legacyRecordFields(match.record);
                        const exact = match.confidence === "exact";
                        const linkedHere = match.record.claimed_by === p.id;
                        const linkedElsewhere = Boolean(match.record.claimed_by) && !linkedHere;
                        return (
                          <div
                            key={match.record.id}
                            className={`mt-2 rounded-lg border px-3 py-2 text-xs ${exact ? "border-success/40 bg-success/10" : "border-amber-300 bg-amber-50"}`}
                          >
                            <div className={`font-semibold ${exact ? "text-success" : "text-amber-900"}`}>
                              {exact ? "Legacy roster match" : "Possible legacy roster match"} ({describeLegacyMatchBasis(match)})
                            </div>
                            {/* The same identifying fields the Legacy Member Records page shows,
                                so staff can tell two same-named holders apart here. */}
                            <dl className="mt-1 grid gap-x-3 gap-y-0.5 text-ink sm:grid-cols-2">
                              <div><span className="text-muted">Name:</span> <span className="font-medium">{fields.name}</span></div>
                              <div><span className="text-muted">Email:</span> <span className="font-medium">{fields.email}</span></div>
                              <div><span className="text-muted">Credential:</span> <span className="font-medium">{fields.credential}</span></div>
                              <div><span className="text-muted">Expires:</span> <span className="font-medium">{fields.expires}</span></div>
                            </dl>
                            <div className="mt-1.5">
                              {linkedHere ? (
                                <span className="font-semibold text-success">Linked to this account</span>
                              ) : linkedElsewhere ? (
                                <span className="font-semibold text-muted">Already linked to another account</span>
                              ) : (
                                <LinkLegacyRecordButton
                                  memberId={p.id}
                                  legacyRecordId={match.record.id}
                                  needsConfirmation={match.ambiguous}
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                  </td>
                  <td className="px-5 py-3 text-muted">{fmt(p.account_submitted_at)}</td>
                  <td className="px-5 py-3"><AccountApprovalActions memberId={p.id} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!list.loadError && (
        <AdminListPager
          list={list}
          noun="account awaiting approval"
          nounPlural="accounts awaiting approval"
          prevHref={page > 1 ? adminListHref("/admin/approvals", sp, "page", page - 1) : null}
          nextHref={page < list.lastPage ? adminListHref("/admin/approvals", sp, "page", page + 1) : null}
        />
      )}
    </>
  );
}
