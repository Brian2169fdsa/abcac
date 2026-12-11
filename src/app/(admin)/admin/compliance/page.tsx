import { requireStaff } from "@/lib/auth/current-user";
import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { computeCompliance, requirementsFromSchedule, type CeuLike } from "@/lib/ceu-compliance";
import { findScheduleFor, type CertSchedule } from "@/lib/schedules";

export const dynamic = "force-dynamic";

type Sb = ReturnType<typeof createSupabaseServerClient>;

interface CertRow {
  id: string;
  member_id: string;
  cert_type: string | null;
  expiration_date: string | null;
}

interface CeuRow {
  member_id: string;
  hours: number | null;
  category: string | null;
}

interface ProfileRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

function fmt(d: string | null) {
  return d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—";
}

/**
 * Read every row of a query, paging past PostgREST's 1,000-row response cap —
 * otherwise members beyond the first thousand certifications / CEU records are
 * silently left out and shown as "Behind".
 */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = [];
  const PAGE = 1000;
  for (let from = 0; from < 100_000; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) return { rows, error: error.message };
    const batch = (data as T[] | null) ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return { rows, error: null };
}

async function loadSchedules(sb: Sb): Promise<CertSchedule[]> {
  try {
    const { data, error } = await sb
      .from("cert_schedules")
      .select("credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days");
    if (error) return [];
    return (data as CertSchedule[] | null) ?? [];
  } catch {
    return []; // table missing → the ABCAC defaults apply
  }
}

export default async function AdminCompliancePage() {
  await requireStaff();
  const sb = createSupabaseServerClient();

  const [certsRes, ceusRes, schedules] = await Promise.all([
    fetchAll<CertRow>((from, to) =>
      sb.from("certifications").select("id, member_id, cert_type, expiration_date").eq("status", "active").order("id", { ascending: true }).range(from, to),
    ),
    fetchAll<CeuRow>((from, to) =>
      sb.from("ceu_records").select("member_id, hours, category").eq("status", "approved").order("id", { ascending: true }).range(from, to),
    ),
    loadSchedules(sb),
  ]);
  const loadError = certsRes.error ?? ceusRes.error;

  const certRows = certsRes.rows;
  const activeMemberIds = Array.from(new Set(certRows.map((c) => c.member_id)));

  // Profiles for those members, in chunks (a single `in.(…)` with thousands of
  // ids overflows the request URL).
  const profileById = new Map<string, ProfileRow>();
  for (let i = 0; i < activeMemberIds.length; i += 200) {
    const { data } = await sb
      .from("profiles")
      .select("id, first_name, last_name, email")
      .in("id", activeMemberIds.slice(i, i + 200));
    for (const p of (data ?? []) as ProfileRow[]) profileById.set(p.id, p);
  }

  const ceuByMember = ceusRes.rows.reduce<Record<string, CeuLike[]>>((acc, row) => {
    (acc[row.member_id] ??= []).push({ hours: row.hours, category: row.category, status: "approved" });
    return acc;
  }, {});

  // One row per active credential, measured against THAT credential's schedule
  // (Cert Schedules page); credentials with no schedule use the ABCAC defaults.
  const rows = certRows.map((cert) => {
    const schedule = findScheduleFor(schedules, cert.cert_type);
    const comp = computeCompliance(ceuByMember[cert.member_id] ?? [], requirementsFromSchedule(schedule));
    return { cert, profile: profileById.get(cert.member_id) ?? null, comp, hasSchedule: Boolean(schedule) };
  });

  // Behind first, then soonest expiration.
  rows.sort((a, b) => {
    if (a.comp.compliant !== b.comp.compliant) return a.comp.compliant ? 1 : -1;
    return (a.cert.expiration_date ?? "9999").localeCompare(b.cert.expiration_date ?? "9999");
  });
  const behind = rows.filter((r) => !r.comp.compliant).length;

  return (
    <>
      <h1 className="text-2xl font-bold">CEU Compliance</h1>
      <p className="mb-6 text-muted">
        Approved CEU hours for every active certification, measured against that credential&apos;s requirements on the{" "}
        <Link href="/admin/schedules" className="font-semibold text-brand hover:underline">Cert Schedules</Link> page.{" "}
        {rows.length > 0 && <>{behind} of {rows.length} behind. </>}
        Hours are all approved hours on the member&apos;s file; they are not limited to the current renewal cycle.
      </p>
      {loadError && (
        <p className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">Compliance data could not be fully loaded: {loadError}</p>
      )}

      <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th>
              <th className="px-5 py-3">Credential</th>
              <th className="px-5 py-3">Expires</th>
              <th className="px-5 py-3">Approved hrs</th>
              <th className="px-5 py-3">Ethics</th>
              <th className="px-5 py-3">Cultural Diversity</th>
              <th className="px-5 py-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-8 text-center text-muted">
                  No members with active certifications found.
                </td>
              </tr>
            ) : (
              rows.map(({ cert, profile, comp, hasSchedule }) => {
                const name =
                  [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") ||
                  profile?.email ||
                  "View member";
                return (
                  <tr key={cert.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3 font-semibold">
                      <Link href={`/admin/members/${cert.member_id}`} className="text-brand hover:underline">{name}</Link>
                      <div className="text-xs font-normal text-muted">{profile?.email}</div>
                    </td>
                    <td className="px-5 py-3 text-muted">
                      {cert.cert_type ?? "—"}
                      {!hasSchedule && <div className="text-xs">No schedule set — default requirements</div>}
                    </td>
                    <td className="px-5 py-3 text-muted">{fmt(cert.expiration_date)}</td>
                    <td className="px-5 py-3 text-muted">{comp.totalApproved} / {comp.requiredTotal}</td>
                    <td className="px-5 py-3 text-muted">{comp.ethics} / {comp.requiredEthics}</td>
                    <td className="px-5 py-3 text-muted">{comp.cultural} / {comp.requiredCultural}</td>
                    <td className="px-5 py-3">
                      {comp.compliant ? (
                        <span className="inline-flex items-center rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">
                          Compliant
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                          Behind
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
