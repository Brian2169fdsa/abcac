import { requireUserId } from "@/lib/auth/current-user";
import type { ReactNode } from "react";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { CtaButton } from "@/components/cta-button";
import { RenewalCertStatus } from "@/components/account/renewals-cert-status";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import {
  computeCompliance,
  governingCredential,
  requirementLabel,
  requirementsFromSchedule,
  standingNote,
  requirementClaim,
  CREDENTIALS_UNAVAILABLE_NOTE,
  REQUIREMENT_PROVISIONAL_NOTE,
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNAVAILABLE_NOTE,
} from "@/lib/ceu-compliance";
import {
  CERT_SCHEDULE_SELECT,
  type CertSchedule,
  findScheduleFor,
  computeDueFromExpiration,
} from "@/lib/schedules";
import Link from "next/link";
import { formatDate as fmt } from "@/lib/format";

export const metadata = { title: "Renewals" };
export const dynamic = "force-dynamic";

interface Cert {
  id: string;
  member_id: string;
  cert_type: string | null;
  cert_number: string | null;
  status: string | null;
  expiration_date: string | null;
  sync_enabled: boolean | null;
}

interface CeuRecord {
  id: string;
  member_id: string;
  hours: number | null;
  category: string | null;
  status: string | null;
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

function daysLeft(expiration: string | null): number | null {
  if (!expiration) return null;
  const exp = new Date(expiration).getTime();
  const now = Date.now();
  return Math.ceil((exp - now) / (1000 * 60 * 60 * 24));
}

export default async function RenewalsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();

  const [certRes, ceuRes, scheduleRes] = await Promise.all([
    // EVERY credential, not only the active ones. The "Active certifications"
    // table below still shows only active rows, but CEU readiness must be
    // scored against the credential that GOVERNS the member, and roughly 144 of
    // the 260 live certifications are recorded expired — the legacy roster
    // being invited in. Reading active-only told every one of those members
    // that the requirement for a CAC "is not yet set", which is false, blames
    // ABCAC, and sits on the page they opened in order to reinstate.
    supabase
      .from("certifications")
      .select("*")
      .eq("member_id", __authUserId),
    supabase.from("ceu_records").select("*").eq("member_id", __authUserId),
    // Reference rules — read-only to any authenticated member. Degrade gracefully
    // if the table/rows are absent: a credential with no row reads as "requirement
    // not yet set" rather than being scored against the counselor 40/3/3.
    supabase
      .from("cert_schedules")
      .select(CERT_SCHEDULE_SELECT),
  ]);

  // A failed read must never be rendered as "you hold nothing": with the
  // governing-credential rule, an unreadable certifications table would
  // otherwise tell a CAC holder they do not hold an ABCAC credential. Say so in
  // one plain sentence instead, and never show the Postgres text.
  const loadError =
    certRes.error || ceuRes.error || scheduleRes.error
      ? logAndMask(
          "account/renewals load",
          certRes.error ?? ceuRes.error ?? scheduleRes.error,
          MEMBER_LOAD_ERROR,
        )
      : null;

  const allCerts: Cert[] = (certRes.data ?? []) as Cert[];
  // The table below is headed "Active certifications" and keeps that meaning.
  const certs: Cert[] = allCerts
    .filter((c) => c.status === "active")
    .sort((a, b) => {
      const aDate = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
      const bDate = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
      return aDate - bDate;
    });

  const schedules: CertSchedule[] = (scheduleRes.data as CertSchedule[]) ?? [];

  const ceuRecords: CeuRecord[] = (ceuRes.data as CeuRecord[]) ?? [];
  // CEU readiness is scored against ONE cert_schedules row — the same row the
  // CEU tracker and the admin Compliance screen read. Where ABCAC has not set a
  // requirement, this page says so instead of scoring the member against the
  // counselor 40/3/3.
  // WHICH credential governs, and which of the three member states this is,
  // are decided by governingCredential() — the one definition, read by the
  // dashboard, /account/ceus and /account/certification too. A second copy of
  // the rule here would let this page and /account/ceus tell the same member
  // two different things about the same credential.
  const { credential: governing, standing } = governingCredential(allCerts);
  const primaryCredential = governing?.cert_type ?? null;
  const primarySchedule = findScheduleFor(schedules, primaryCredential);
  const compliance = computeCompliance(ceuRecords, requirementsFromSchedule(primarySchedule));
  // WHICH of the four things this page may say. Both `standing` and
  // `compliance.status` are computed from reads that may have failed: a failed
  // certifications read leaves `allCerts` as [] and so reports standing "none"
  // ("no credential to renew yet"), and a failed cert_schedules read leaves
  // `schedules` as [] and so reports "unknown" ("requirement not yet set").
  // Neither is knowable from an unreadable table, so the claim comes from
  // `loadError` — the only signal that distinguishes empty from unreadable.
  const claim = requirementClaim({
    readFailed: loadError !== null,
    standing,
    status: compliance.status,
  });
  const unreadable = claim === "unavailable";
  const unknown = claim === "unpublished";
  /** The one state where "ABCAC has not published it yet" is actually true. */
  const unsetForHolder = unknown && standing === "active";

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Renewals"
        intro={
          standing === "expired"
            ? "Your credential has lapsed. Here are the hours on your record and what reinstating it is measured against."
            : standing === "none"
              ? "Track your credentials and CEU readiness for renewal."
              : "Track your active credentials and CEU readiness for renewal."
        }
      />

      <Section compact>
        {loadError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError}
          </div>
        )}
        {/* CEU Readiness Card */}
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-bold">CEU readiness for renewal</h2>
            {unreadable ? (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                {REQUIREMENT_UNAVAILABLE_LABEL}
              </span>
            ) : standing === "none" ? (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                No credential to renew yet
              </span>
            ) : unknown ? (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700">
                Requirement not yet set
              </span>
            ) : compliance.compliant ? (
              <span className="inline-flex items-center rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800">
                Compliant{compliance.requirementsConfirmed ? "" : " (provisional)"}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">
                Not yet compliant
              </span>
            )}
          </div>
          {unreadable ? (
            <p className="mt-3 text-sm text-muted">{REQUIREMENT_UNAVAILABLE_NOTE}</p>
          ) : unknown ? (
            <p className="mt-3 text-sm text-muted">
              {standingNote(standing)}
              {unsetForHolder ? (
                <>
                  {" "}
                  Your approved hours are listed below and will be scored as soon as ABCAC
                  publishes the requirement for {primaryCredential ?? "your credential"}.
                </>
              ) : null}
            </p>
          ) : standing === "expired" ? (
            <p className="mt-3 text-sm text-muted">{standingNote(standing)}</p>
          ) : null}
          {!unknown && !compliance.requirementsConfirmed && (
            <p className="mt-3 text-sm text-muted">{REQUIREMENT_PROVISIONAL_NOTE}</p>
          )}
          {/* NO SCORE WHERE THERE IS NOTHING TO SCORE AGAINST: each column
              prints `hours / requirement`, which with an unreadable requirement
              is "0 / not set" under a banner saying the page could not be read. */}
          {unreadable ? null : (
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <div className="text-sm text-muted">Hours remaining</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">
                {compliance.remaining === null ? "—" : compliance.remaining}
              </div>
              <div className="mt-0.5 text-xs text-muted">
                {compliance.totalApproved} / {requirementLabel(compliance.requiredTotal)} approved
              </div>
            </div>
            <div>
              <div className="text-sm text-muted">Ethics</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">
                {compliance.ethics} / {requirementLabel(compliance.requiredEthics)}
              </div>
              {compliance.ethicsRemaining !== null && compliance.ethicsRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">
                  {compliance.ethicsRemaining} hr{compliance.ethicsRemaining !== 1 ? "s" : ""} needed
                </div>
              )}
            </div>
            <div>
              <div className="text-sm text-muted">Cultural Diversity</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">
                {compliance.cultural} / {requirementLabel(compliance.requiredCultural)}
              </div>
              {compliance.culturalRemaining !== null && compliance.culturalRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">
                  {compliance.culturalRemaining} hr{compliance.culturalRemaining !== 1 ? "s" : ""} needed
                </div>
              )}
            </div>
          </div>
          )}
          {/* Clinical Supervision only applies to credentials whose schedule
              asks for it (CCS: 6 hours). Shown when the row says so, or when
              the row leaves it unset, never as a bare "0 / 0" and never to
              someone with no credential on file (same gate as /account/ceus). */}
          {!unreadable && compliance.requiredClinicalSupervision !== 0 && standing !== "none" && (
            <div className="mt-4 border-t border-line pt-4">
              <div className="text-sm text-muted">Clinical Supervision</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">
                {compliance.clinicalSupervision} / {requirementLabel(compliance.requiredClinicalSupervision)}
              </div>
              {compliance.clinicalSupervisionRemaining !== null &&
                compliance.clinicalSupervisionRemaining > 0 && (
                  <div className="mt-0.5 text-xs text-amber-600">
                    {compliance.clinicalSupervisionRemaining} hr
                    {compliance.clinicalSupervisionRemaining !== 1 ? "s" : ""} needed
                  </div>
                )}
            </div>
          )}
          {compliance.inServiceExcluded > 0 && (
            <p className="mt-4 text-xs text-muted">
              {compliance.inServiceExcluded} in-service hour
              {compliance.inServiceExcluded !== 1 ? "s" : ""} above the {compliance.inServiceMax}-hour
              ceiling stay on your record but do not count toward the total.
            </p>
          )}
        </div>

        {/* Active Certifications Table */}
        <div className="mt-6">
          <h2 className="mb-3 font-display text-lg font-bold">Active certifications</h2>
          {certs.length === 0 ? (
            <div className="rounded-xl border border-line bg-surface p-8 text-center">
              {/* An unreadable certifications table is not an empty one. Both
                  branches below are claims about what the member holds, and
                  one of them sends a CAC holder to file a NEW initial
                  application. Neither may be printed on a failed read. */}
              {unreadable ? (
                <p className="text-muted">{CREDENTIALS_UNAVAILABLE_NOTE}</p>
              ) : (
                <>
              {/* A lapsed holder also has no ACTIVE certification, but telling
                  them to start an initial application contradicts
                  /account/certification, which pre-selects recertification to
                  reinstate. Roughly 144 of the 260 live certifications are
                  recorded expired, so this is the common case, not the edge. */}
              {standing === "expired" ? (
                <>
                  <p className="text-muted">
                    Your {primaryCredential ?? "ABCAC credential"} has expired
                    {governing?.expiration_date ? ` (${fmt(governing.expiration_date)})` : ""}, so
                    there is nothing in the renewal window right now.
                  </p>
                  <p className="mt-2 text-sm text-muted">
                    Recertification reinstates it — you do not need a new initial application.
                    ABCAC will confirm any additional reinstatement steps for your credential.{" "}
                    <Link
                      href="/account/certification"
                      className="font-semibold text-brand hover:underline"
                    >
                      Start recertification
                    </Link>
                    .
                  </p>
                </>
              ) : (
                <>
                  <p className="text-muted">You have no active certifications at this time.</p>
                  <p className="mt-2 text-sm text-muted">
                    Ready to get certified?{" "}
                    <Link href="/account/apply" className="font-semibold text-brand hover:underline">
                      Start an application
                    </Link>
                    .
                  </p>
                </>
              )}
                </>
              )}
            </div>
          ) : (
            <>
            <div className="hidden overflow-x-auto rounded-xl border border-line bg-surface md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                    <th className="px-4 py-3">Certification</th>
                    <th className="px-4 py-3">Number</th>
                    <th className="px-4 py-3">Expires</th>
                    <th className="px-4 py-3">Days left</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {certs.map((c) => {
                    // Prefer the schedule engine (grace-aware) when this credential
                    // has a cert_schedules row AND a known expiration date; otherwise
                    // fall back to the prior raw days-until-expiry behavior.
                    const schedule = findScheduleFor(schedules, c.cert_type);
                    const due =
                      schedule && c.expiration_date
                        ? computeDueFromExpiration(schedule, c.expiration_date)
                        : null;
                    const days = due ? due.daysUntilDue : daysLeft(c.expiration_date);
                    // Past due date but still inside grace = treat as "soon"/amber,
                    // only flag Expired once the grace window has fully lapsed.
                    const isExpired = due
                      ? due.lapsed
                      : days !== null && days < 0;
                    const isSoon = due
                      ? !due.lapsed && days !== null && days <= 90
                      : days !== null && days >= 0 && days <= 90;
                    return (
                      <tr key={c.id} className="border-b border-line last:border-0">
                        <td className="px-4 py-3 font-semibold text-ink">{c.cert_type ?? "—"}</td>
                        <td className="px-4 py-3 text-muted">{c.cert_number ?? "—"}</td>
                        <td className="px-4 py-3 text-muted">{fmt(c.expiration_date)}</td>
                        <td className="px-4 py-3">
                          {days === null ? (
                            <span className="text-muted">—</span>
                          ) : isExpired ? (
                            <RenewalCertStatus tone="expired" label="Expired" />
                          ) : due?.inGracePeriod ? (
                            <RenewalCertStatus tone="grace" label="In grace" />
                          ) : isSoon ? (
                            <RenewalCertStatus tone="soon" label={`${days}d`} />
                          ) : (
                            <span className="text-muted">{days}d</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <CtaButton
                              href="/account/certification"
                              size="sm"
                            >
                              Start Renewal
                            </CtaButton>
                            <Link
                              href="/account/certification"
                              className="text-xs font-semibold text-brand hover:underline"
                            >
                              Submit recertification
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <ul className="space-y-3 md:hidden">
              {certs.map((c) => {
                // Same grace-aware due computation as the desktop table above.
                const schedule = findScheduleFor(schedules, c.cert_type);
                const due =
                  schedule && c.expiration_date
                    ? computeDueFromExpiration(schedule, c.expiration_date)
                    : null;
                const days = due ? due.daysUntilDue : daysLeft(c.expiration_date);
                const isExpired = due
                  ? due.lapsed
                  : days !== null && days < 0;
                const isSoon = due
                  ? !due.lapsed && days !== null && days <= 90
                  : days !== null && days >= 0 && days <= 90;
                return (
                  <li key={c.id} className="rounded-xl border border-line bg-surface p-4">
                    <div className="text-sm font-semibold text-ink">{c.cert_type ?? "—"}</div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
                      <Field label="Number">{c.cert_number ?? "—"}</Field>
                      <Field label="Expires">{fmt(c.expiration_date)}</Field>
                      <Field label="Days left">
                        {days === null ? (
                          <span className="text-muted">—</span>
                        ) : isExpired ? (
                          <RenewalCertStatus tone="expired" label="Expired" />
                        ) : due?.inGracePeriod ? (
                          <RenewalCertStatus tone="grace" label="In grace" />
                        ) : isSoon ? (
                          <RenewalCertStatus tone="soon" label={`${days}d`} />
                        ) : (
                          <span className="text-muted">{days}d</span>
                        )}
                      </Field>
                    </dl>
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                      <CtaButton
                        href="/account/certification"
                        size="sm"
                      >
                        Start Renewal
                      </CtaButton>
                      <Link
                        href="/account/certification"
                        className="text-xs font-semibold text-brand hover:underline"
                      >
                        Submit recertification
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
            </>
          )}
        </div>
      </Section>
    </>
  );
}
