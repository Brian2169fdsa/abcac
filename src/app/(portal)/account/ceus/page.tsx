import { requireUserId } from "@/lib/auth/current-user";
import type { ReactNode } from "react";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { CeuSubmitForm } from "@/components/ceu-submit-form";
import { EditCeuForm, DeleteCeuButton } from "@/components/account/ceu-record-actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  computeCompliance,
  governingCredential,
  requirementLabel,
  requirementsFromSchedule,
  standingNote,
  requirementClaim,
  REQUIREMENT_PROVISIONAL_NOTE,
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNAVAILABLE_NOTE,
  REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE,
} from "@/lib/ceu-compliance";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { CERT_SCHEDULE_SELECT, type CertSchedule, findScheduleFor } from "@/lib/schedules";
import { formatDate as fmt } from "@/lib/format";

export const metadata = { title: "CEU Tracker" };
export const dynamic = "force-dynamic";

interface Ceu {
  id: string; course_name: string | null; provider: string | null; hours: number | null;
  category: string | null; completion_date: string | null; status: string | null;
}

/** Label/value pair used by the stacked mobile card layout. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm text-muted">{children}</dd>
    </div>
  );
}

export default async function CeusPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const [ceuRes, certRes, scheduleRes] = await Promise.all([
    supabase.from("ceu_records").select("*").eq("member_id", __authUserId).order("completion_date", { ascending: false }),
    // EVERY credential, not only the active ones. Roughly 144 of the 260 live
    // certifications are recorded expired — the legacy roster being invited in
    // — and an active-only read left every one of those members reading
    // "ABCAC has not published this requirement yet" about a CAC whose
    // schedule has been published for years. governingCredential() picks the
    // row and names the member's standing.
    supabase.from("certifications").select("cert_type, expiration_date, status").eq("member_id", __authUserId),
    supabase
      .from("cert_schedules")
      .select(CERT_SCHEDULE_SELECT),
  ]);
  // A failed read must never show the member raw Postgres text, and must never
  // be mistaken for "you have logged nothing": say so in one plain sentence.
  const loadError =
    ceuRes.error || certRes.error || scheduleRes.error
      ? logAndMask(
          "account/ceus load",
          ceuRes.error ?? certRes.error ?? scheduleRes.error,
          MEMBER_LOAD_ERROR,
        )
      : null;
  const records = (ceuRes.data as Ceu[]) ?? [];
  const certs =
    (certRes.data as { cert_type: string | null; expiration_date: string | null; status: string | null }[]) ?? [];
  const schedules = (scheduleRes.data as CertSchedule[]) ?? [];
  // THE requirement for this member: one row of cert_schedules, read through
  // ceu-compliance. Nothing on this page carries a fixed 40 / 3 / 3 any more,
  // and a requirement ABCAC has not set reads "not set" rather than 0. Which
  // credential's row, and which of the three member states this is, are both
  // decided by governingCredential() so the dashboard cannot differ.
  const { credential: primaryCert, standing } = governingCredential(certs);
  const requirements = requirementsFromSchedule(findScheduleFor(schedules, primaryCert?.cert_type));
  const compliance = computeCompliance(records, requirements);
  // WHICH of the four things this page may say about the requirement. `standing`
  // and `compliance.status` are both derived from reads that may have failed —
  // a failed cert_schedules read leaves `schedules` as [] and so reports
  // "unknown", a failed certifications read leaves `certs` as [] and so reports
  // standing "none" — so the claim is decided from `loadError`, which is the
  // only signal that can tell an unreadable table from an empty one.
  const claim = requirementClaim({
    readFailed: loadError !== null,
    standing,
    status: compliance.status,
  });
  const unreadable = claim === "unavailable";
  const unknown = claim === "unpublished";
  /** True only in the one state where "ABCAC has not published it" is the truth. */
  const unsetForHolder = unknown && standing === "active";
  const pct = compliance.percent ?? 0;
  const ethicsPct =
    compliance.requiredEthics && compliance.requiredEthics > 0
      ? Math.min(100, Math.round((compliance.ethics / compliance.requiredEthics) * 100))
      : 0;
  const culturalPct =
    compliance.requiredCultural && compliance.requiredCultural > 0
      ? Math.min(100, Math.round((compliance.cultural / compliance.requiredCultural) * 100))
      : 0;
  // Clinical Supervision is only a requirement for some credentials (CCS: 6
  // hours). Hide the tile where the schedule says 0 rather than show "0 / 0".
  // With no credential at all there is no supervisory requirement to show, so
  // the tile would read "0 / not set" — a figure about nothing.
  const showSupervision = compliance.requiredClinicalSupervision !== 0 && standing !== "none";

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Continuing Education Unit Tracker"
        intro={
          unreadable
            ? // Says nothing about ABCAC, and nothing about what the member
              // holds: neither is knowable from a read that failed. The amber
              // banner below carries MEMBER_LOAD_ERROR.
              "Log your CEU hours. We could not load your CEU requirement just now, so your hours are recorded but not scored on this page."
            : standing === "none"
            ? "Log your CEU hours. You do not hold an ABCAC credential yet, so there is nothing to renew — your hours are kept on your record and count once your credential is issued."
            : unknown
              ? "Log your CEU hours. ABCAC has not published the renewal requirement for your credential yet, so your hours are recorded but not scored."
              : standing === "expired"
                ? // The published figure is the RENEWAL schedule, and it is named as
                  // that. Whether reinstatement asks for the same hours is an open
                  // ABCAC question — see REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE,
                  // printed in the note below.
                  `Log your CEU hours. Your credential has expired — these figures are the ${requirementLabel(compliance.requiredTotal)}-hour renewal requirement published for the ${primaryCert?.cert_type ?? "credential"} you held.`
                : `Log your CEU hours and track progress toward your ${requirementLabel(compliance.requiredTotal)}-hour renewal requirement.`
        }
      />
      <Section compact>
        {loadError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError}
          </div>
        )}
        <div className="mb-6 flex items-start gap-4 rounded-xl border border-info/20 bg-info/5 px-5 py-4">
          <span className="shrink-0 rounded bg-info px-3 py-1 text-xs font-semibold text-white">Note</span>
          <div className="text-sm text-ink">
            {unreadable ? (
              <p>{REQUIREMENT_UNAVAILABLE_NOTE}</p>
            ) : unknown ? (
              <p>
                {standingNote(standing)}
                {unsetForHolder ? (
                  <>
                    {" "}Keep logging your hours — they are saved against your record and will be
                    scored as soon as ABCAC publishes the requirement for{" "}
                    {primaryCert?.cert_type ?? "your credential"}.
                  </>
                ) : null}
              </p>
            ) : (
              <p>
                {standing === "expired" ? <>{standingNote(standing)}{" "}</> : null}
                Recertification requires <strong>{requirementLabel(compliance.requiredTotal)} CEU hours</strong> per
                renewal cycle, including <strong>{requirementLabel(compliance.requiredEthics)} hrs Ethics</strong> and{" "}
                <strong>{requirementLabel(compliance.requiredCultural)} hrs Cultural Diversity</strong>
                {compliance.requiredClinicalSupervision && compliance.requiredClinicalSupervision > 0 ? (
                  <>
                    {" "}and <strong>{compliance.requiredClinicalSupervision} hrs Clinical Supervision</strong>
                  </>
                ) : null}
                . All training must be specifically related to substance abuse.
              </p>
            )}
            {/* Only where a figure was actually printed above. With an unknown
                requirement there is no number to mistake for a reinstatement
                rule, and standingNote() has already said so. */}
            {standing === "expired" && !unknown && (
              <p className="mt-2 text-muted">{REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE}</p>
            )}
            {compliance.inServiceMax !== null && (
              <p className="mt-2 text-muted">
                At most <strong>{compliance.inServiceMax} hours</strong> of in-service training may count
                toward the total. File those under the &ldquo;In-Service&rdquo; category.
              </p>
            )}
            {!compliance.requirementsConfirmed && !unknown && (
              <p className="mt-2 text-muted">{REQUIREMENT_PROVISIONAL_NOTE}</p>
            )}
          </div>
        </div>
        {/* NO SCORE WHERE THERE IS NOTHING TO SCORE AGAINST. Every tile below
            prints `hours / requirement`, which with an unreadable requirement
            reads "0 / not set" — a figure about nothing, printed under a banner
            saying the page could not be read. The hours themselves are listed
            further down, unscored. */}
        {unreadable ? (
          <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">
            {REQUIREMENT_UNAVAILABLE_LABEL}. Your renewal progress is not shown on this page right now.
          </div>
        ) : (
        <>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Total Completed</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{compliance.totalApproved} / {requirementLabel(compliance.requiredTotal)}</div>
            {compliance.requiredTotal === null ? (
              <div className="mt-3 text-sm text-muted">Requirement not yet set</div>
            ) : (
              <>
                <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={compliance.totalApproved} aria-valuemin={0} aria-valuemax={compliance.requiredTotal} aria-label="Approved CEU hours toward renewal"><div className="h-full bg-brand" style={{ width: `${pct}%` }} /></div>
                <div className="mt-2 text-sm text-muted">{pct}%</div>
              </>
            )}
          </div>
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Ethics</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{compliance.ethics} / {requirementLabel(compliance.requiredEthics)}</div>
            {compliance.requiredEthics === null ? (
              <div className="mt-3 text-sm text-muted">Requirement not yet set</div>
            ) : (
              <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={compliance.ethics} aria-valuemin={0} aria-valuemax={compliance.requiredEthics} aria-label="Ethics CEU hours"><div className="h-full bg-success" style={{ width: `${ethicsPct}%` }} /></div>
            )}
          </div>
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Cultural Diversity</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{compliance.cultural} / {requirementLabel(compliance.requiredCultural)}</div>
            {compliance.requiredCultural === null ? (
              <div className="mt-3 text-sm text-muted">Requirement not yet set</div>
            ) : (
              <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={compliance.cultural} aria-valuemin={0} aria-valuemax={compliance.requiredCultural} aria-label="Cultural Diversity CEU hours"><div className="h-full bg-accent" style={{ width: `${culturalPct}%` }} /></div>
            )}
          </div>
          {showSupervision ? (
            <div className="rounded-xl border border-line bg-surface p-6">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Clinical Supervision</div>
              <div className="mt-1 font-display text-3xl font-bold text-brand">{compliance.clinicalSupervision} / {requirementLabel(compliance.requiredClinicalSupervision)}</div>
              <div className="mt-2 text-sm text-muted">
                {compliance.requiredClinicalSupervision === null
                  ? "Requirement not yet set"
                  : compliance.clinicalSupervisionRemaining === 0
                    ? "Requirement met"
                    : `${compliance.clinicalSupervisionRemaining} hours remaining`}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-surface p-6">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Hours Remaining</div>
              <div className="mt-1 font-display text-3xl font-bold text-brand">
                {compliance.remaining === null ? "—" : compliance.remaining}
              </div>
              <div className="mt-2 text-sm text-muted">
                {compliance.remaining === null ? "Requirement not yet set" : "hours remaining"}
              </div>
            </div>
          )}
        </div>
        {/* Renewal Compliance Card */}
        <div className="mt-5 rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-bold">Renewal compliance</h2>
            {unknown ? (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                {standing === "none" ? "No credential to renew yet" : "Requirement not yet set"}
              </span>
            ) : compliance.compliant ? (
              <span className="inline-flex items-center rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800">Compliant{compliance.requirementsConfirmed ? "" : " (provisional)"}</span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Not yet</span>
            )}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <div className="text-sm text-muted">Hours remaining</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.remaining === null ? "—" : compliance.remaining}</div>
            </div>
            <div>
              <div className="text-sm text-muted">Ethics</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.ethics} / {requirementLabel(compliance.requiredEthics)}</div>
              {compliance.ethicsRemaining !== null && compliance.ethicsRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">{compliance.ethicsRemaining} hr{compliance.ethicsRemaining !== 1 ? "s" : ""} needed</div>
              )}
            </div>
            <div>
              <div className="text-sm text-muted">Cultural Diversity</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.cultural} / {requirementLabel(compliance.requiredCultural)}</div>
              {compliance.culturalRemaining !== null && compliance.culturalRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">{compliance.culturalRemaining} hr{compliance.culturalRemaining !== 1 ? "s" : ""} needed</div>
              )}
            </div>
          </div>
          {compliance.inServiceExcluded > 0 && (
            <p className="mt-4 text-xs text-muted">
              {compliance.inServiceExcluded} in-service hour{compliance.inServiceExcluded !== 1 ? "s" : ""} above the{" "}
              {compliance.inServiceMax}-hour ceiling stay on your record but do not count toward the total.
            </p>
          )}
        </div>
        </>
        )}
        <div className="mt-6"><CeuSubmitForm /></div>
      </Section>

      <Section compact title="Your CEU records">
        {records.length === 0 ? (
          // An unreadable ceu_records table is not an empty one, and "No CEU
          // records yet" is the sentence a member acts on by logging an hour
          // they have already logged.
          loadError ? (
            <p className="text-muted">
              We could not load your CEU records just now, so none are listed here. That is not a
              statement that you have logged none — refresh in a moment.
            </p>
          ) : (
          <p className="text-muted">No CEU records yet. Use “Log CEU Hours” above to add your first entry.</p>
          )
        ) : (
          <>
          <div className="hidden overflow-x-auto rounded-xl border border-line bg-surface md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3">Course</th><th className="px-4 py-3">Provider</th><th className="px-4 py-3">Hours</th>
                  <th className="px-4 py-3">Category</th><th className="px-4 py-3">Completed</th><th className="px-4 py-3">Status</th><th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.id} className="border-b border-line last:border-0 align-top">
                    <td className="px-4 py-3 text-ink">{r.course_name ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{r.provider ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{r.hours ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{r.category ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{fmt(r.completion_date)}</td>
                    <td className="px-4 py-3 capitalize text-muted">{r.status ?? "—"}</td>
                    <td className="px-4 py-3">
                      {r.status === "pending" && (
                        <div className="flex flex-wrap gap-1">
                          <EditCeuForm record={r} />
                          <DeleteCeuButton id={r.id} />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 md:hidden">
            {records.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-surface p-4">
                <div className="text-sm font-semibold text-ink">{r.course_name ?? "—"}</div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
                  <Field label="Provider">{r.provider ?? "—"}</Field>
                  <Field label="Hours">{r.hours ?? "—"}</Field>
                  <Field label="Category">{r.category ?? "—"}</Field>
                  <Field label="Completed">{fmt(r.completion_date)}</Field>
                  <Field label="Status"><span className="capitalize">{r.status ?? "—"}</span></Field>
                </dl>
                {r.status === "pending" && (
                  <div className="mt-3 flex flex-wrap gap-1 border-t border-line pt-3">
                    <EditCeuForm record={r} />
                    <DeleteCeuButton id={r.id} />
                  </div>
                )}
              </li>
            ))}
          </ul>
          </>
        )}
      </Section>
    </>
  );
}
