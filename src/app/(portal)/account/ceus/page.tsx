import { requireUserId } from "@/lib/auth/current-user";
import type { ReactNode } from "react";
import Link from "next/link";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { CeuSubmitForm } from "@/components/ceu-submit-form";
import { EditCeuForm, DeleteCeuButton } from "@/components/account/ceu-record-actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { computeCompliance, requirementsFromSchedule } from "@/lib/ceu-compliance";
import { type CertSchedule, findScheduleFor } from "@/lib/schedules";
import { ceuDecision } from "../staff-decisions";
import { ViewFileButton } from "@/components/view-file-button";

export const metadata = { title: "CEU Tracker" };
export const dynamic = "force-dynamic";

interface Ceu {
  id: string; course_name: string | null; provider: string | null; hours: number | null;
  category: string | null; completion_date: string | null; status: string | null;
  admin_notes: string | null;
  /** Path of the uploaded certificate in the private `ceu-certificates` bucket, if any. */
  certificate_url?: string | null;
}
function fmt(d: string | null) {
  return d ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "—";
}

/** Reviewer note (or the absence of a reason) under a decided CEU record. Plain text only. */
function DecisionNote({ record }: { record: Ceu }) {
  const { note, reasonMissing } = ceuDecision(record);
  if (note) {
    return (
      <p className="mt-2 whitespace-pre-line rounded border border-line bg-bg px-3 py-2 text-sm text-muted">
        <span className="font-semibold text-ink">Note from ABCAC: </span>
        {note}
      </p>
    );
  }
  if (reasonMissing) {
    return (
      <p className="mt-2 text-sm text-muted">
        ABCAC did not record a reason for this decision.{" "}
        <Link href="/account/messages" className="font-semibold text-brand hover:text-brand-600">Message ABCAC</Link> if you have questions.
      </p>
    );
  }
  return null;
}

function statusClass(status: string | null) {
  if (status === "approved") return "text-success";
  if (status === "rejected") return "text-red-600";
  return "text-muted";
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
  const [{ data }, { data: certData, error: certError }, { data: scheduleData }] = await Promise.all([
    supabase.from("ceu_records").select("*").eq("member_id", __authUserId).order("completion_date", { ascending: false }),
    supabase.from("certifications").select("cert_type, expiration_date, status").eq("member_id", __authUserId).eq("status", "active"),
    supabase
      .from("cert_schedules")
      .select("credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days, notes"),
  ]);
  const records = (data as Ceu[]) ?? [];
  const activeCerts = (certData as { cert_type: string | null; expiration_date: string | null }[]) ?? [];
  const schedules = (scheduleData as CertSchedule[]) ?? [];
  // Use the soonest-expiring active credential's schedule when known.
  const primaryCert = activeCerts
    .slice()
    .sort((a, b) => {
      const aD = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
      const bD = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
      return aD - bD;
    })[0];
  const requirements = requirementsFromSchedule(findScheduleFor(schedules, primaryCert?.cert_type));
  const REQUIRED = requirements.total;
  const approved = records.filter((r) => r.status === "approved");
  const total = approved.reduce((s, r) => s + Number(r.hours || 0), 0);
  const pct = Math.min(100, Math.round((total / REQUIRED) * 100));
  const byCat = (cat: string) => approved.filter((r) => r.category === cat).reduce((s, r) => s + Number(r.hours || 0), 0);
  const ethics = byCat("Ethics");
  const cultural = byCat("Cultural Diversity");
  const ethicsPct = requirements.ethics > 0 ? Math.min(100, Math.round((ethics / requirements.ethics) * 100)) : 100;
  const culturalPct = requirements.cultural > 0 ? Math.min(100, Math.round((cultural / requirements.cultural) * 100)) : 100;
  const compliance = computeCompliance(records, requirements);
  // A member with no active credential (a new applicant, or a lapsed holder)
  // has nothing to renew, so there is no hour target to measure against. Only
  // drop the target when the credential lookup actually succeeded and came back
  // empty — a failed lookup keeps the standard tracker rather than guessing.
  const noActiveCredential = !certError && activeCerts.length === 0;

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Continuing Education Unit Tracker" intro={noActiveCredential ? "Log your continuing education hours and see what ABCAC has reviewed." : `Log your CEU hours and track progress toward your ${REQUIRED}-hour renewal requirement.`} />
      <Section compact>
        {noActiveCredential ? (
          <>
            <div className="mb-6 flex items-start gap-4 rounded-xl border border-info/20 bg-info/5 px-5 py-4">
              <span className="shrink-0 rounded bg-info px-3 py-1 text-xs font-semibold text-white">Note</span>
              <p className="text-sm text-ink">
                You don&apos;t have an active ABCAC credential on file, so there is no renewal requirement to track yet.
                You can still log hours here. Once a credential is active on your account, this page shows the hours
                required for its renewal and your progress toward them.
              </p>
            </div>
            <div className="grid gap-5 sm:grid-cols-3">
              <div className="rounded-xl border border-line bg-surface p-6">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">Approved Hours</div>
                <div className="mt-1 font-display text-3xl font-bold text-brand">{total}</div>
              </div>
              <div className="rounded-xl border border-line bg-surface p-6">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">Ethics</div>
                <div className="mt-1 font-display text-3xl font-bold text-brand">{ethics}</div>
              </div>
              <div className="rounded-xl border border-line bg-surface p-6">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">Cultural Diversity</div>
                <div className="mt-1 font-display text-3xl font-bold text-brand">{cultural}</div>
              </div>
            </div>
          </>
        ) : (
          <>
        <div className="mb-6 flex items-start gap-4 rounded-xl border border-info/20 bg-info/5 px-5 py-4">
          <span className="shrink-0 rounded bg-info px-3 py-1 text-xs font-semibold text-white">Note</span>
          <p className="text-sm text-ink">
            Recertification requires <strong>{REQUIRED} CEU hours</strong> per renewal cycle, including{" "}
            <strong>{requirements.ethics} hrs Ethics</strong> and <strong>{requirements.cultural} hrs Cultural Diversity</strong>.
            All training must be specifically related to substance abuse.
          </p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Total Completed</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{total} / {REQUIRED}</div>
            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={total} aria-valuemin={0} aria-valuemax={REQUIRED} aria-label="Approved CEU hours toward renewal"><div className="h-full bg-brand" style={{ width: `${pct}%` }} /></div>
            <div className="mt-2 text-sm text-muted">{pct}%</div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Ethics</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{ethics} / {requirements.ethics}</div>
            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={ethics} aria-valuemin={0} aria-valuemax={requirements.ethics} aria-label="Ethics CEU hours"><div className="h-full bg-success" style={{ width: `${ethicsPct}%` }} /></div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Cultural Diversity</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{cultural} / {requirements.cultural}</div>
            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={cultural} aria-valuemin={0} aria-valuemax={requirements.cultural} aria-label="Cultural Diversity CEU hours"><div className="h-full bg-accent" style={{ width: `${culturalPct}%` }} /></div>
          </div>
          <div className="rounded-xl border border-line bg-surface p-6">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Hours Remaining</div>
            <div className="mt-1 font-display text-3xl font-bold text-brand">{compliance.remaining}</div>
            <div className="mt-2 text-sm text-muted">hours remaining</div>
          </div>
        </div>
        {/* Renewal Compliance Card */}
        <div className="mt-5 rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-bold">Renewal compliance</h2>
            {compliance.compliant ? (
              <span className="inline-flex items-center rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800">Compliant</span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Not yet</span>
            )}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <div>
              <div className="text-sm text-muted">Hours remaining</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.remaining}</div>
            </div>
            <div>
              <div className="text-sm text-muted">Ethics</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.ethics} / {compliance.requiredEthics}</div>
              {compliance.ethicsRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">{compliance.ethicsRemaining} hr{compliance.ethicsRemaining !== 1 ? "s" : ""} needed</div>
              )}
            </div>
            <div>
              <div className="text-sm text-muted">Cultural Diversity</div>
              <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.cultural} / {compliance.requiredCultural}</div>
              {compliance.culturalRemaining > 0 && (
                <div className="mt-0.5 text-xs text-amber-600">{compliance.culturalRemaining} hr{compliance.culturalRemaining !== 1 ? "s" : ""} needed</div>
              )}
            </div>
          </div>
        </div>
          </>
        )}
        <div className="mt-6"><CeuSubmitForm /></div>
      </Section>

      <Section compact title="Your CEU records">
        {records.length === 0 ? (
          <p className="text-muted">No CEU records yet. Use “Log CEU Hours” above to add your first entry.</p>
        ) : (
          <>
          <div className="hidden overflow-x-auto rounded-xl border border-line bg-surface md:block" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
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
                    <td className="px-4 py-3 text-ink">
                      {r.course_name ?? "—"}
                      {r.certificate_url && <div className="mt-1"><ViewFileButton bucket="ceu-certificates" path={r.certificate_url} label="View certificate" /></div>}
                      <DecisionNote record={r} />
                    </td>
                    <td className="px-4 py-3 text-muted">{r.provider ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{r.hours ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{r.category ?? "—"}</td>
                    <td className="px-4 py-3 text-muted">{fmt(r.completion_date)}</td>
                    <td className={`px-4 py-3 capitalize ${statusClass(r.status)}`}>{r.status ?? "—"}</td>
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
                  <Field label="Status"><span className={`capitalize ${statusClass(r.status)}`}>{r.status ?? "—"}</span></Field>
                </dl>
                {r.certificate_url && <div className="mt-3"><ViewFileButton bucket="ceu-certificates" path={r.certificate_url} label="View certificate" /></div>}
                <DecisionNote record={r} />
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
