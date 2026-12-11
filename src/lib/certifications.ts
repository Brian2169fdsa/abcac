// ABCAC — credential status helpers for the member-facing certificate pages.
//
// `certifications.status` is free text (no CHECK constraint). The values the
// app writes are:
//   pending  — self-reported at signup, awaiting staff review of the account
//   active   — issued by staff / activated on account approval
//   expired  — set by staff (or the legacy import for inactive roster rows)
//   revoked  — set by staff
// Nothing flips `active` to `expired` when expiration_date passes, so "is this
// credential good today" always needs the date as well as the status. These
// helpers are the one place that rule lives for the member certificate page and
// the certificate download route.

import { isPastExpiration } from "@/lib/directory";

export type CredentialStanding = "active" | "expired" | "pending" | "revoked" | "suspended" | "inactive";

export interface CredentialStatusInput {
  status: string | null | undefined;
  expiration_date?: string | null;
}

/** What a credential row means today, from its status AND expiration date. */
export function credentialStanding(cert: CredentialStatusInput, now: Date = new Date()): CredentialStanding {
  const status = (cert.status ?? "").trim().toLowerCase();
  if (status === "active") return isPastExpiration(cert.expiration_date, now) ? "expired" : "active";
  if (status === "expired" || status === "pending" || status === "revoked" || status === "suspended") return status;
  return "inactive";
}

export const CREDENTIAL_STANDING_LABEL: Record<CredentialStanding, string> = {
  active: "Active",
  expired: "Expired",
  pending: "Pending review",
  revoked: "Revoked",
  suspended: "Suspended",
  inactive: "Inactive",
};

export type CertificateDownloadBlock = "account_not_approved" | "not_active" | "expired";

/**
 * Whether the official certificate / wallet card may be produced for a
 * credential: the account must be approved and the credential active and not
 * past its expiration date. Returns null when allowed, otherwise the reason.
 */
export function certificateDownloadBlock(
  cert: CredentialStatusInput,
  accountStatus: string | null | undefined,
  now: Date = new Date(),
): CertificateDownloadBlock | null {
  if (accountStatus !== "approved") return "account_not_approved";
  const standing = credentialStanding(cert, now);
  if (standing === "active") return null;
  return standing === "expired" && (cert.status ?? "").trim().toLowerCase() === "active" ? "expired" : "not_active";
}

export const CERTIFICATE_BLOCK_MESSAGE: Record<CertificateDownloadBlock, string> = {
  account_not_approved: "Downloads are available once your account is approved.",
  not_active: "Downloads are available for active credentials.",
  expired: "This credential is past its expiration date. Downloads return once it is renewed.",
};
