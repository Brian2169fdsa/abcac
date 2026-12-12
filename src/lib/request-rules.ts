// ABCAC — who may file a member request, and what the request has to say.
//
// Three rules, all of them previously missing:
//
//  1. A VERIFICATION request is ABCAC confirming a credential the member holds.
//     The form's "Certification to verify" select was built in the browser and
//     nothing checked the answer, so a member with no credentials could submit
//     a request with no credential at all, and a member could submit someone
//     else's certification id. Ownership is now checked here before the insert
//     and again by migration 065's guard_verification_write.
//
//  2. An OUT-OF-ARIZONA reciprocity transfer moves an ABCAC-issued credential
//     to another IC&RC board and carries the $150 fee, so the member has to
//     hold one, and the credential named has to be that one rather than free
//     text. An INTO-Arizona notice is the opposite case — the credential
//     belongs to another board — so it stays open to everyone.
//
//  3. A NAME CHANGE record has to carry the name the portal holds today: staff
//     compare "current" against the ID document. The old form posted whatever
//     string the page had rendered, which was empty when the profile had no
//     name. `currentLegalName` is the single definition, used by the form and
//     mirrored by migration 065's guard_name_change_write.
//
// Plus the staff-facing label for an unpaid transfer, so an out-of-Arizona
// request whose $150 fee has not arrived reads as "Awaiting payment" on the
// admin queue instead of looking like any other pending request.
//
// Everything here is pure (tests/request-rules.test.ts). Member-facing strings
// are plain English: a blocked request is a thing the member can understand and
// act on, never a database error.

/** A credential the member has on file, as the request forms offer it. */
export interface CredentialOnFile {
  /** The form's option value: `cert:<id>` for issued, `other:<id>` otherwise. */
  value: string;
  label: string;
  /** The public.certifications id — null for a member-recorded credential. */
  certId: string | null;
  kind: "issued" | "other";
}

export type RequestCheck = { ok: true } | { ok: false; reason: string };

export const VERIFICATION_NEEDS_CREDENTIAL =
  "A verification letter confirms a credential you hold, and there is nothing on your record to verify yet. Once ABCAC issues your certification — or you add a credential from another board under Certifications — you can request a verification here.";

export const VERIFICATION_PICK_CREDENTIAL =
  "Choose which of your credentials ABCAC should verify.";

export const RECIPROCITY_OUT_NEEDS_CREDENTIAL =
  "A transfer out of Arizona moves an ABCAC-issued credential to another board, and there is no ABCAC credential on your record yet. If you believe this is wrong, message ABCAC and we will check your file. To report a credential you hold in another state, choose “Transfer INTO Arizona”.";

export const NAME_CHANGE_NEEDS_CURRENT_NAME =
  "We do not have your current legal name on file, so there is nothing to change it from. Add your name under Profile first, then come back to this form.";

/** Issued ABCAC credentials only — what an out-of-Arizona transfer can move. */
export function issuedCredentials(credentials: CredentialOnFile[]): CredentialOnFile[] {
  return credentials.filter((c) => c.kind === "issued" && Boolean(c.certId));
}

/** May this member ask for a verification letter at all? */
export function canRequestVerification(credentials: CredentialOnFile[]): RequestCheck {
  return credentials.length > 0 ? { ok: true } : { ok: false, reason: VERIFICATION_NEEDS_CREDENTIAL };
}

/**
 * Resolve the picked option to the credential it names. A value that is not one
 * of this member's own credentials is refused, so the request can never name a
 * credential the member does not hold.
 */
export function resolveVerificationSelection(
  credentials: CredentialOnFile[],
  value: string | null | undefined,
): { ok: true; credential: CredentialOnFile; certId: string | null } | { ok: false; reason: string } {
  const eligible = canRequestVerification(credentials);
  if (!eligible.ok) return eligible;
  const picked = credentials.find((c) => c.value === (value ?? "").trim());
  if (!picked) return { ok: false, reason: VERIFICATION_PICK_CREDENTIAL };
  return { ok: true, credential: picked, certId: picked.certId };
}

/** May this member start a transfer in this direction? */
export function canRequestReciprocity(
  direction: "out_of_az" | "into_az",
  credentials: CredentialOnFile[],
): RequestCheck {
  if (direction === "into_az") return { ok: true }; // inbound notice: the credential is another board's
  return issuedCredentials(credentials).length > 0
    ? { ok: true }
    : { ok: false, reason: RECIPROCITY_OUT_NEEDS_CREDENTIAL };
}

/**
 * The member's current legal name as the portal holds it, or null when the
 * portal holds none. Middle name is included when present: this is the string
 * staff hold against the ID document.
 */
export function currentLegalName(
  profile: { first_name?: string | null; middle_name?: string | null; last_name?: string | null } | null | undefined,
): string | null {
  const parts = [profile?.first_name, profile?.middle_name, profile?.last_name]
    .map((part) => (part ?? "").trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(" ") : null;
}

/** May this member file a name-change request? */
export function canRequestNameChange(
  profile: { first_name?: string | null; middle_name?: string | null; last_name?: string | null } | null | undefined,
): RequestCheck {
  return currentLegalName(profile) ? { ok: true } : { ok: false, reason: NAME_CHANGE_NEEDS_CURRENT_NAME };
}

// ── Staff view of a reciprocity request ──────────────────────────────────────

/** The fields the staff label is decided from. */
export interface ReciprocityStatusRow {
  direction?: string | null;
  status?: string | null;
  payment_status?: string | null;
}

export interface ReciprocityStaffStatus {
  /** What the admin queue shows in the Status column. */
  label: string;
  /** True when the $150 transfer fee has not arrived yet. */
  awaitingPayment: boolean;
}

/**
 * The status staff should see. An out-of-Arizona transfer whose fee is still
 * unpaid reads "Awaiting payment", because that — not the review — is what the
 * request is waiting on: the member may have abandoned Stripe Checkout, or be
 * waiting on an invoice. Once the fee is paid, or the request has been decided,
 * the decision is what matters and the plain status is shown.
 */
export function reciprocityStaffStatus(row: ReciprocityStatusRow): ReciprocityStaffStatus {
  const status = (row.status ?? "pending").trim() || "pending";
  const direction = (row.direction ?? "").trim();
  const payment = (row.payment_status ?? "none").trim();
  const undecided = status === "pending" || status === "in_review" || status === "under_review";
  if (direction === "out_of_az" && payment === "unpaid" && undecided) {
    return { label: "Awaiting payment", awaitingPayment: true };
  }
  return { label: status.replace(/_/g, " "), awaitingPayment: false };
}
