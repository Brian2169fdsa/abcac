// ABCAC — pure helpers for the staff Applications pages (no server imports).

import { matchesSearch } from "../finance/helpers";

/** Application types that end in a credential being issued or renewed. */
export const INITIAL_APP_TYPES = ["initial", "initial_certification"];
export const RENEWAL_APP_TYPE = "renewal";

/** Statuses staff work with (a draft is the member's own unsubmitted state). */
export const APPLICATION_STATUS_FILTERS = [
  { value: "", label: "Any status" },
  { value: "submitted", label: "Submitted" },
  { value: "under_review", label: "Under review" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Not approved" },
] as const;

/** "initial_certification" → "Initial Certification". */
export function titleCase(value: string | null | undefined): string {
  return (value ?? "").replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export interface ApplicationListRow {
  app_type: string | null;
  status: string | null;
  cert_type: string | null;
  profiles?: { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
}

/** The application types present in the list, for the Type filter, A → Z. */
export function applicationTypeOptions(rows: readonly ApplicationListRow[]): { value: string; label: string }[] {
  const types = Array.from(new Set(rows.map((r) => r.app_type).filter((t): t is string => Boolean(t)))).sort();
  return types.map((value) => ({ value, label: titleCase(value) }));
}

/** Apply the list's Type and Status filters and the member search. Order is kept. */
export function filterApplications<T extends ApplicationListRow>(
  rows: readonly T[],
  filters: { q: string; type: string; status: string },
): T[] {
  return rows.filter((row) => {
    if (filters.type && row.app_type !== filters.type) return false;
    if (filters.status && row.status !== filters.status) return false;
    return matchesSearch(filters.q, [row.profiles?.first_name, row.profiles?.last_name, row.profiles?.email, row.cert_type]);
  });
}

export interface NextStep {
  title: string;
  body: string;
  href: string;
  linkLabel: string;
}

/**
 * What staff do after approving an application that changes a credential.
 *   • Initial certification → issue the credential. The link opens the
 *     member's record at the "Issue a certification" form, where this
 *     application is listed under "Approved — awaiting a certificate"; choosing
 *     it fills in the member and the credential type.
 *   • Renewal → approve the renewal on the Renewals page, which moves the
 *     expiration date forward. (Issuing a second certificate for a renewal
 *     would leave the member with two rows for one credential.)
 * Null when nothing is left to do.
 */
export function nextStepFor(
  application: { id: string; member_id?: string | null; app_type?: string | null; status?: string | null; cert_type?: string | null; profiles?: { email?: string | null } | null },
  certificateIssued: boolean,
): NextStep | null {
  if (application.status !== "approved" || !application.member_id || certificateIssued) return null;
  const type = application.app_type ?? "";
  if (INITIAL_APP_TYPES.includes(type)) {
    if (!application.cert_type) return null;
    return {
      title: `Approved — the ${application.cert_type} credential has not been issued yet`,
      body: `Open the member's record and, under "Issue a certification", choose this application from "Approved — awaiting a certificate". The member and the ${application.cert_type} credential are filled in for you; add the certificate number and dates, then issue it.`,
      href: `/admin/members/${application.member_id}?issueFor=${application.id}#certifications`,
      linkLabel: `Issue the ${application.cert_type} credential`,
    };
  }
  if (type === RENEWAL_APP_TYPE) {
    const search = application.profiles?.email ? `?q=${encodeURIComponent(application.profiles.email)}` : "";
    return {
      title: "Approved — the credential's expiration date has not been extended yet",
      body: `Approve the renewal on the Renewals page to move the ${application.cert_type ?? "credential"}'s expiration date forward by its renewal cycle and notify the member.`,
      href: `/admin/renewals${search}`,
      linkLabel: "Approve the renewal",
    };
  }
  return null;
}
