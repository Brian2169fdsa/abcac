import { adminReadError } from "@/lib/admin-list-window";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  computeCompliance,
  requirementLabel,
  requirementsFromSchedule,
  type CeuLike,
  type ComplianceResult,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT, type CertSchedule, findScheduleFor } from "@/lib/schedules";

export const dynamic = "force-dynamic";

interface CertRow {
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

/**
 * One cell of the table. A requirement ABCAC has not set prints "not set",
 * never "x / 0" and never "x / 40" — staff must be able to see at a glance
 * which credentials are still waiting on a decision.
 */
function Progress({ earned, required }: { earned: number; required: number | null }) {
  if (required === null) {
    return <span className="text-muted">{earned} / not set</span>;
  }
  return (
    <span className="text-muted">
      {earned} / {required}
    </span>
  );
}

function StatusBadge({ comp }: { comp: ComplianceResult }) {
  if (comp.status === "unknown") {
    return (
      <span
        className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700"
        title={`Requirement not set by ABCAC: ${comp.unknownRequirements.join(", ")}`}
      >
        Requirement not set
      </span>
    );
  }
  if (comp.compliant) {
    return (
      <span className="inline-flex items-center rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">
        Compliant{comp.requirementsConfirmed ? "" : " (provisional)"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
      Behind{comp.requirementsConfirmed ? "" : " (provisional)"}
    </span>
  );
}

export default async function AdminCompliancePage() {
  const sb = createSupabaseServerClient();

  // Active certifications carry the credential whose SCHEDULE decides the
  // requirement, so they are selected here rather than just the member id.
  const [certsRes, ceusRes, schedulesRes] = await Promise.all([
    sb
      .from("certifications")
      .select("member_id, cert_type, expiration_date")
      .eq("status", "active"),
    sb.from("ceu_records").select("member_id, hours, category").eq("status", "approved"),
    sb.from("cert_schedules").select(CERT_SCHEDULE_SELECT),
  ]);

  // Every one of these three reads is load-bearing for EVERY row, and
  // supabase-js resolves a failed query: `(ceusRes.data ?? [])` discarded the
  // error and left an empty array, which is not "no hours" — it is "we could
  // not read the hours", and the table scored every member against it and
  // printed "Behind" for the entire roster. That is the worst shape this
  // defect takes anywhere in the console: not a blank screen staff can see
  // through, but a confident, fabricated non-compliance finding on members who
  // have met their requirement, on the screen renewal decisions are made from.
  // A failed `certifications` read empties the table instead, and a failed
  // `cert_schedules` read marks every published requirement "not set".
  //
  // So the page refuses to score anybody over a read it did not get. All
  // three are bound before one is chosen to show, rather than `??`-chained:
  // `??` would short-circuit and leave the second and third failures out of
  // the server log, which is the only place anybody can see what went wrong.
  const loadError =
    [
      adminReadError(certsRes, "admin/compliance:certifications"),
      adminReadError(ceusRes, "admin/compliance:ceus"),
      adminReadError(schedulesRes, "admin/compliance:schedules"),
    ].find((message) => message !== null) ?? null;

  const certRows = (loadError ? [] : (certsRes.data ?? [])) as CertRow[];
  const ceuRows = (loadError ? [] : (ceusRes.data ?? [])) as CeuRow[];
  const schedules = (loadError ? [] : (schedulesRes.data ?? [])) as CertSchedule[];

  // Unique member IDs that have at least one active certification
  const activeMemberIds = Array.from(new Set(certRows.map((c) => c.member_id)));

  // Fetch profiles for those members only
  let profileRows: ProfileRow[] = [];
  let profilesError: string | null = null;
  if (activeMemberIds.length > 0) {
    const profilesRes = await sb
      .from("profiles")
      .select("id, first_name, last_name, email")
      .in("id", activeMemberIds);
    profilesError = adminReadError(profilesRes, "admin/compliance:profiles");
    profileRows = (profilesError ? [] : (profilesRes.data ?? [])) as ProfileRow[];
  }
  const readError = loadError ?? profilesError;

  // Group CEU records by member_id
  const ceuByMember = ceuRows.reduce<Record<string, CeuLike[]>>((acc, row) => {
    if (!acc[row.member_id]) acc[row.member_id] = [];
    // These records are already approved; pass status through so computeCompliance counts them
    acc[row.member_id].push({ hours: row.hours, category: row.category, status: "approved" });
    return acc;
  }, {});

  // The credential each member is measured against: the soonest-expiring
  // active one, matching the member's own tracker and renewals pages.
  const primaryCertByMember = certRows.reduce<Record<string, CertRow>>((acc, row) => {
    const held = acc[row.member_id];
    if (!held) {
      acc[row.member_id] = row;
      return acc;
    }
    const a = row.expiration_date ? new Date(row.expiration_date).getTime() : Infinity;
    const b = held.expiration_date ? new Date(held.expiration_date).getTime() : Infinity;
    if (a < b) acc[row.member_id] = row;
    return acc;
  }, {});

  // Compute compliance per member against THAT member's credential schedule.
  const rows = profileRows.map((p) => {
    const records = ceuByMember[p.id] ?? [];
    const cert = primaryCertByMember[p.id];
    const schedule = findScheduleFor(schedules, cert?.cert_type);
    const comp = computeCompliance(records, requirementsFromSchedule(schedule));
    return { profile: p, credential: cert?.cert_type ?? null, comp };
  });

  // Sort: Behind first, then credentials with no published requirement, then Compliant.
  const rank = (s: ComplianceResult["status"]) =>
    s === "behind" ? 0 : s === "unknown" ? 1 : 2;
  rows.sort((a, b) => rank(a.comp.status) - rank(b.comp.status));

  const unsetCredentials = Array.from(
    new Set(
      rows
        .filter((r) => r.comp.status === "unknown")
        .map((r) => r.credential ?? "no credential on file"),
    ),
  ).sort();
  const provisionalCredentials = Array.from(
    new Set(
      rows
        .filter((r) => r.comp.status !== "unknown" && !r.comp.requirementsConfirmed)
        .map((r) => r.credential ?? "no credential on file"),
    ),
  ).sort();

  return (
    <>
      <h1 className="text-2xl font-bold">CEU Compliance</h1>
      <p className="mb-4 text-muted">
        Renewal compliance for every member with an active certification, scored against that
        credential&rsquo;s row in{" "}
        <a href="/admin/schedules" className="font-semibold text-brand hover:underline">
          Cert Schedules
        </a>{" "}
        — not a single fixed 40/3/3. Change a requirement there and this screen, the member&rsquo;s
        CEU tracker and renewals all follow.
      </p>

      {readError && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <strong>Nobody has been scored.</strong> {readError} Nothing below is a
          compliance finding about any member — do not act on this screen, and do not
          quote it to a member, until it has loaded.
        </div>
      )}
      {unsetCredentials.length > 0 && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <strong>Awaiting an ABCAC decision.</strong> No published CE requirement for{" "}
          {unsetCredentials.join(", ")}. Those members are shown as &ldquo;Requirement not
          set&rdquo; rather than scored against another credential&rsquo;s hours. Enter the hours in
          Cert Schedules once ABCAC confirms them.
        </div>
      )}
      {provisionalCredentials.length > 0 && (
        <div className="mb-6 rounded-xl border border-line bg-surface px-5 py-4 text-sm text-muted">
          <strong className="text-ink">Provisional requirements.</strong> The hours on file for{" "}
          {provisionalCredentials.join(", ")} are placeholders pending ABCAC confirmation. Do not
          quote them to a member as final.
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Member</th>
              <th className="px-5 py-3">Credential</th>
              <th className="px-5 py-3">Approved hrs</th>
              <th className="px-5 py-3">Ethics</th>
              <th className="px-5 py-3">Cultural Diversity</th>
              <th className="px-5 py-3">Clinical Supervision</th>
              <th className="px-5 py-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-8 text-center text-muted">
                  {readError
                    ? "Compliance could not be read, so nothing is listed. This is not a statement that no member holds an active certification."
                    : "No members with active certifications found."}
                </td>
              </tr>
            ) : (
              rows.map(({ profile, credential, comp }) => {
                const name =
                  [profile.first_name, profile.last_name].filter(Boolean).join(" ") ||
                  profile.email ||
                  "—";
                return (
                  <tr key={profile.id} className="border-b border-line last:border-0">
                    <td className="px-5 py-3 font-semibold">
                      <div>{name}</div>
                      <div className="text-xs text-muted">{profile.email}</div>
                    </td>
                    <td className="px-5 py-3 text-muted">{credential ?? "—"}</td>
                    <td className="px-5 py-3">
                      <Progress earned={comp.totalApproved} required={comp.requiredTotal} />
                    </td>
                    <td className="px-5 py-3">
                      <Progress earned={comp.ethics} required={comp.requiredEthics} />
                    </td>
                    <td className="px-5 py-3">
                      <Progress earned={comp.cultural} required={comp.requiredCultural} />
                    </td>
                    <td className="px-5 py-3">
                      {comp.requiredClinicalSupervision === 0 ? (
                        <span className="text-muted">not required</span>
                      ) : (
                        <Progress
                          earned={comp.clinicalSupervision}
                          required={comp.requiredClinicalSupervision}
                        />
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge comp={comp} />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="mt-4 text-xs text-muted">
        In-service hours above a credential&rsquo;s ceiling are kept on the member&rsquo;s record but
        do not count toward the total. A requirement shown as &ldquo;{requirementLabel(null)}&rdquo;
        has no number in Cert Schedules yet.
      </p>
    </>
  );
}
