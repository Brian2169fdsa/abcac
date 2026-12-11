/**
 * What the Renewals page tells a member who holds no active credential.
 * Pure — no I/O. Standing and the next step come from the dashboard's own
 * helpers (../dashboard-standing), so the two pages cannot disagree: a former
 * holder is told to renew / reinstate, never to "start an application".
 */
import { insightNextStep, memberStanding, type InsightNextStep, type MemberStanding } from "../dashboard-standing";

export interface LapsedCert {
  id: string;
  cert_type: string | null;
  cert_number: string | null;
  status: string | null;
  expiration_date: string | null;
}

/** Expired credentials, most recently expired first; those with no date last. */
export function lapsedCredentials<C extends LapsedCert>(certs: readonly C[] | null | undefined): C[] {
  return (certs ?? [])
    .filter((cert) => cert.status === "expired")
    .sort((a, b) => (b.expiration_date ?? "").localeCompare(a.expiration_date ?? ""));
}

export interface NoActiveCredentialState {
  standing: MemberStanding;
  /** Former holder only: the credentials that lapsed, to show with their expiry dates. */
  lapsed: LapsedCert[];
  /** Former holder only: renew / reinstate, or follow the renewal already filed. Null otherwise. */
  nextStep: InsightNextStep | null;
}

/**
 * Meaningful only when the member has no active credential ("active" standing
 * returns no lapsed list and no step — the page shows the active table then).
 */
export function noActiveCredentialState(input: {
  certs: readonly LapsedCert[] | null | undefined;
  profileCertStatus?: string | null;
  /** Status of the member's latest initial / renewal application, if any. */
  certApplicationStatus?: string | null;
}): NoActiveCredentialState {
  const standing = memberStanding(input.certs, input.profileCertStatus);
  if (standing !== "lapsed") return { standing, lapsed: [], nextStep: null };
  return {
    standing,
    lapsed: lapsedCredentials(input.certs),
    nextStep: insightNextStep({ standing, certApplicationStatus: input.certApplicationStatus }),
  };
}
