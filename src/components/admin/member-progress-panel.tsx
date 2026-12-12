import {
  requirementLabel,
  REQUIREMENT_UNAVAILABLE_LABEL,
  type ComplianceResult,
} from "@/lib/ceu-compliance";

export interface ProgressCert {
  cert_type?: string | null;
  status?: string | null;
  expiration_date?: string | null;
}

export interface ProgressApplication {
  app_type?: string | null;
  cert_type?: string | null;
  status?: string | null;
  submitted_at?: string | null;
}

function cap(s: string | null | undefined) {
  return (s ?? "—").replace(/_/g, " ");
}

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-bg p-4">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-xl font-bold text-ink">{value}</div>
      {sub != null && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

/**
 * Cockpit panel: a compact "where this member stands" summary — certifications,
 * CEU progress (computed via ceu-compliance) and current application stage.
 */
export function MemberProgressPanel({
  certs,
  compliance,
  applications,
  requirementReadable = true,
}: {
  certs: ProgressCert[];
  compliance: ComplianceResult;
  applications: ProgressApplication[];
  /**
   * False when the `cert_schedules` read FAILED, so `compliance.status ===
   * "unknown"` and `compliance.requiredTotal === null` are the shape of a fault
   * rather than evidence that ABCAC published nothing. Defaults to true so an
   * existing caller keeps its meaning.
   *
   * Without this the CEU tile read `0 / not set hrs` under the sub-label
   * "Requirement not set by ABCAC" — on the same page whose CEU card now
   * badges the very same read "Could not be loaded" a few hundred pixels
   * below. Two answers to one question, and staff can act on the wrong one by
   * retyping a schedule row that is already correct.
   */
  requirementReadable?: boolean;
}) {
  // A requirement ABCAC has not published has no denominator to print and no
  // shortfall to name: the tile says so instead of inventing a target.
  //
  // But an unreadable one has no denominator either, and the two are NOT the
  // same claim. `requirementReadable` is checked FIRST, for the same reason
  // `requirementClaim()` in @/lib/ceu-compliance puts `readFailed` first and
  // the CEU card on this page checks `schedulesUnavailable` before
  // `compliance.status === "unknown"`: the status and the totals are all
  // derived from the read that failed, so they are not evidence of anything.
  const requirementUnreadable = !requirementReadable;
  const requirementUnknown = requirementReadable && compliance.status === "unknown";

  /**
   * The denominator for every CEU figure in this panel.
   *
   * `requirementLabel(null)` prints "not set", which is an assertion about
   * ABCAC's own configuration; a failed read is no evidence for it. So print an
   * em dash instead — the same choice `requirementDenominator` makes in the CEU
   * card on this page (src/app/(admin)/admin/members/[id]/page.tsx), rather
   * than a second spelling of it. That helper is page-local, hence this one.
   *
   * The NUMERATORS stay: every earned figure comes from `ceu_records`, a
   * DIFFERENT read that succeeded, so those hours are true and worth showing.
   * The dash says only that there is no figure here to divide them by; the
   * sub-label below carries the reason.
   */
  const requirementDenominator = (value: number | null) =>
    requirementUnreadable ? "—" : requirementLabel(value);

  const activeCerts = certs.filter((c) => (c.status ?? "").toLowerCase() === "active");
  const primaryCert = activeCerts[0] ?? certs[0] ?? null;
  // Most recent application by submitted_at (page already sorts desc, but be safe).
  const currentApp = applications
    .slice()
    .sort((a, b) => {
      const aT = a.submitted_at ? new Date(a.submitted_at).getTime() : 0;
      const bT = b.submitted_at ? new Date(b.submitted_at).getTime() : 0;
      return bT - aT;
    })[0] ?? null;

  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      <h3 className="mb-3 text-sm font-semibold text-ink">Progress snapshot</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile
          label="Certification"
          value={primaryCert ? cap(primaryCert.cert_type) : "None"}
          sub={
            primaryCert
              ? <span className="capitalize">{cap(primaryCert.status)}</span>
              : `${certs.length} on record`
          }
        />
        <Tile
          label="CEU progress"
          value={`${compliance.totalApproved} / ${requirementDenominator(compliance.requiredTotal)} hrs`}
          sub={
            requirementUnreadable
              ? REQUIREMENT_UNAVAILABLE_LABEL
              : requirementUnknown
                ? "Requirement not set by ABCAC"
                : compliance.compliant
                  ? `Compliant${compliance.requirementsConfirmed ? "" : " (provisional)"}`
                  : `${compliance.remaining} hrs remaining`
          }
        />
        <Tile
          label="Application"
          value={currentApp ? cap(currentApp.status) : "None"}
          sub={currentApp ? cap(currentApp.app_type) : "No active application"}
        />
      </div>

      {/* CEU progress bar + category breakdown */}
      <div className="mt-4">
        <div className="mb-1 flex items-center justify-between text-xs text-muted">
          <span>Renewal compliance</span>
          <span>{compliance.percent === null ? "not scored" : `${compliance.percent}%`}</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-bg">
          <div
            className={`h-full rounded-full ${compliance.compliant ? "bg-success" : "bg-brand"}`}
            style={{ width: `${compliance.percent ?? 0}%` }}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span>
            Ethics {compliance.ethics} / {requirementDenominator(compliance.requiredEthics)}
          </span>
          <span>
            Cultural Diversity {compliance.cultural} / {requirementDenominator(compliance.requiredCultural)}
          </span>
          {compliance.requiredClinicalSupervision !== 0 && (
            <span>
              Clinical Supervision {compliance.clinicalSupervision} /{" "}
              {requirementDenominator(compliance.requiredClinicalSupervision)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
