import { requireUserId } from "@/lib/auth/current-user";
import type { ReactNode } from "react";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { CtaButton } from "@/components/cta-button";
import { RenewalCertStatus } from "@/components/account/renewals-cert-status";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { computeCompliance, type ComplianceResult } from "@/lib/ceu-compliance";
import { credentialReadiness } from "./readiness";
import { noActiveCredentialState } from "./lapsed";
import {
  type CertSchedule,
  findScheduleFor,
  computeDueFromExpiration,
} from "@/lib/schedules";
import Link from "next/link";
import { certificationHubHref } from "@/components/portal/certification-links";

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

function fmt(d: string | null) {
  return d
    ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
    : "—";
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

/** Hours remaining / ethics / cultural for one set of requirements. */
function ReadinessStats({ compliance }: { compliance: ComplianceResult }) {
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-3">
      <div>
        <div className="text-sm text-muted">Hours remaining</div>
        <div className="mt-1 font-display text-2xl font-bold text-ink">{compliance.remaining}</div>
        <div className="mt-0.5 text-xs text-muted">
          {compliance.totalApproved} / {compliance.requiredTotal} approved
        </div>
      </div>
      <div>
        <div className="text-sm text-muted">Ethics</div>
        <div className="mt-1 font-display text-2xl font-bold text-ink">
          {compliance.ethics} / {compliance.requiredEthics}
        </div>
        {compliance.ethicsRemaining > 0 && (
          <div className="mt-0.5 text-xs text-amber-800">
            {compliance.ethicsRemaining} hr{compliance.ethicsRemaining !== 1 ? "s" : ""} needed
          </div>
        )}
      </div>
      <div>
        <div className="text-sm text-muted">Cultural Diversity</div>
        <div className="mt-1 font-display text-2xl font-bold text-ink">
          {compliance.cultural} / {compliance.requiredCultural}
        </div>
        {compliance.culturalRemaining > 0 && (
          <div className="mt-0.5 text-xs text-amber-800">
            {compliance.culturalRemaining} hr{compliance.culturalRemaining !== 1 ? "s" : ""} needed
          </div>
        )}
      </div>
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

  const [{ data: allCertsData }, { data: ceuData }, { data: scheduleData }, { data: profileData }, { data: certAppData }] = await Promise.all([
    // Every credential, not just active ones: a former holder is shown the
    // credential that lapsed instead of being treated as never certified.
    supabase
      .from("certifications")
      .select("*")
      .eq("member_id", __authUserId),
    supabase.from("ceu_records").select("*").eq("member_id", __authUserId),
    // Reference rules — read-only to any authenticated member. Degrade gracefully
    // if the table/rows are absent (falls back to the 90-day / 40-CEU defaults).
    supabase
      .from("cert_schedules")
      .select(
        "credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days, notes",
      ),
    supabase.from("profiles").select("cert_status").eq("id", __authUserId).maybeSingle(),
    // Same "latest initial / renewal application" the dashboard reads.
    supabase
      .from("applications")
      .select("status, app_type, submitted_at")
      .eq("member_id", __authUserId)
      .in("app_type", ["initial", "renewal"])
      .order("submitted_at", { ascending: false })
      .limit(1),
  ]);

  const allCerts: Cert[] = (allCertsData as Cert[] | null) ?? [];
  // Shown only when there is no active credential (see the empty state below).
  const noActive = noActiveCredentialState({
    certs: allCerts,
    profileCertStatus: (profileData as { cert_status?: string | null } | null)?.cert_status,
    certApplicationStatus: (certAppData as { status?: string | null }[] | null)?.[0]?.status,
  });

  const certs: Cert[] = allCerts.filter((c) => c.status === "active").sort((a, b) => {
    const aDate = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
    const bDate = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
    return aDate - bDate;
  });

  const schedules: CertSchedule[] = (scheduleData as CertSchedule[]) ?? [];

  const ceuRecords: CeuRecord[] = ceuData ?? [];
  // CEU readiness is shown for EVERY active credential, each against its own
  // cert_schedules row (40 / 3 / 3 when a credential type has no row). Active
  // credentials already past their expiration date are included, marked expired.
  const readiness = credentialReadiness(certs, ceuRecords, schedules);
  // No active credential yet: show progress against the standard requirement.
  const standardCompliance = computeCompliance(ceuRecords);
  const allCompliant = readiness.length > 0 && readiness.every((r) => r.compliance.compliant);

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Renewals"
        intro="See when each credential is due, whether your CEU hours are ready, and start the renewal from here."
      />

      <Section compact>
        {/* CEU Readiness — one block per active credential */}
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold">CEU readiness for renewal</h2>
            {readiness.length > 1 && (
              <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${allCompliant ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>
                {readiness.filter((r) => r.compliance.compliant).length} of {readiness.length} credentials compliant
              </span>
            )}
          </div>
          {readiness.length === 0 ? (
            <div className="mt-4">
              <p className="text-sm text-muted">
                {noActive.standing === "lapsed"
                  ? "Your credential has expired, so this shows your approved CEU hours against the standard renewal requirement."
                  : "You have no active credential, so this shows your approved CEU hours against the standard renewal requirement."}
              </p>
              <ReadinessStats compliance={standardCompliance} />
            </div>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted">
                Each credential is measured against its own CEU requirement. Only approved CEU hours count.
              </p>
              <ul className="mt-4 space-y-4">
                {readiness.map(({ cert, compliance, expired, hasSchedule }) => (
                  <li key={cert.id} className={`rounded-lg border p-4 ${expired ? "border-red-200 bg-red-50/40" : "border-line"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-ink">
                          {cert.cert_type ?? "Credential"}
                          {cert.cert_number ? <span className="ml-2 text-sm font-normal text-muted">#{cert.cert_number}</span> : null}
                        </div>
                        <div className="mt-0.5 text-xs text-muted">
                          {cert.expiration_date ? `${expired ? "Expired" : "Expires"} ${fmt(cert.expiration_date)}` : "No expiration date on file"}
                          {!hasSchedule && " · standard requirement applied"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {expired && <RenewalCertStatus tone="expired" label="Expired" />}
                        <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${compliance.compliant ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>
                          {compliance.compliant ? "Compliant" : "Not yet compliant"}
                        </span>
                      </div>
                    </div>
                    <ReadinessStats compliance={compliance} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {/* Active Certifications Table */}
        <div className="mt-6">
          <h2 className="mb-3 font-display text-lg font-bold">
            {certs.length === 0 && noActive.standing === "lapsed" ? "Expired certification" : "Active certifications"}
          </h2>
          {certs.length === 0 && noActive.standing === "lapsed" && noActive.nextStep ? (
            <div className="rounded-xl border border-red-200 bg-red-50/40 p-6">
              {noActive.lapsed.length > 0 && (
                <ul className="mb-4 space-y-2">
                  {noActive.lapsed.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3">
                      <div>
                        <span className="font-semibold text-ink">{c.cert_type ?? "Credential"}</span>
                        {c.cert_number ? <span className="ml-2 text-sm text-muted">#{c.cert_number}</span> : null}
                        <div className="mt-0.5 text-xs text-muted">
                          {c.expiration_date ? `Expired ${fmt(c.expiration_date)}` : "Expired — no expiration date on file"}
                        </div>
                      </div>
                      <RenewalCertStatus tone="expired" label="Expired" />
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-sm text-ink">{noActive.nextStep.text}</p>
              <div className="mt-4">
                <CtaButton
                  href={noActive.nextStep.kind === "renew" ? certificationHubHref("renewal", noActive.lapsed[0]?.cert_type) : noActive.nextStep.href}
                  size="sm"
                >
                  {noActive.nextStep.kind === "renew" ? "Start a renewal to reinstate it" : noActive.nextStep.cta}
                </CtaButton>
              </div>
              {noActive.nextStep.kind === "renew" && (
                <p className="mt-3 text-xs text-muted">
                  This opens the Certification tab with Recertification already chosen — pick your credential and start.
                </p>
              )}
            </div>
          ) : certs.length === 0 ? (
            <div className="rounded-xl border border-line bg-surface p-8 text-center">
              <p className="text-muted">You have no active certifications at this time.</p>
              <p className="mt-2 text-sm text-muted">
                Ready to get certified?{" "}
                <Link href={certificationHubHref("initial")} className="font-semibold text-brand hover:underline">
                  Start an application
                </Link>
                .
              </p>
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
                          <CtaButton href={certificationHubHref("renewal", c.cert_type)} size="sm">
                            Start Renewal
                          </CtaButton>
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
                      <CtaButton href={certificationHubHref("renewal", c.cert_type)} size="sm">
                        Start Renewal
                      </CtaButton>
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
