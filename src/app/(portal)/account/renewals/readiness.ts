import { computeCompliance, requirementsFromSchedule, type CeuLike, type ComplianceResult } from "@/lib/ceu-compliance";
import { daysBetween, findScheduleFor, type CertSchedule } from "@/lib/schedules";

export interface ReadinessCert {
  id: string;
  cert_type: string | null;
  cert_number: string | null;
  status: string | null;
  expiration_date: string | null;
}

export interface CredentialReadiness<C extends ReadinessCert = ReadinessCert> {
  cert: C;
  /** True when a cert_schedules row exists for this credential type; false = the 40 / 3 / 3 default applies. */
  hasSchedule: boolean;
  /** CEU progress measured against THIS credential's own requirements. */
  compliance: ComplianceResult;
  /** Whole days until the expiration date (negative once past); null when no date is on file. */
  daysUntilExpiration: number | null;
  /** Status is still "active" but the expiration date has passed. */
  expired: boolean;
}

/**
 * CEU readiness for every active credential, each against its own schedule from
 * cert_schedules — the same calculation the staff CEU Compliance page uses
 * (src/app/(admin)/admin/compliance/page.tsx): the member's approved CEU hours
 * compared with that credential type's total / ethics / cultural requirement.
 *
 * Credentials whose status is "active" but whose expiration date has passed are
 * kept and flagged `expired`, so an overdue credential is never silently
 * dropped. Soonest expiration first; credentials with no date last.
 */
export function credentialReadiness<C extends ReadinessCert>(
  certs: readonly C[],
  ceuRecords: CeuLike[],
  schedules: CertSchedule[],
  asOf: string | Date = new Date(),
): CredentialReadiness<C>[] {
  return certs
    .filter((cert) => cert.status === "active")
    .map((cert) => {
      const schedule = findScheduleFor(schedules, cert.cert_type);
      const daysUntilExpiration = cert.expiration_date ? daysBetween(asOf, cert.expiration_date) : null;
      return {
        cert,
        hasSchedule: Boolean(schedule),
        compliance: computeCompliance(ceuRecords, requirementsFromSchedule(schedule)),
        daysUntilExpiration,
        expired: daysUntilExpiration !== null && daysUntilExpiration < 0,
      };
    })
    .sort((a, b) => (a.daysUntilExpiration ?? Infinity) - (b.daysUntilExpiration ?? Infinity));
}
