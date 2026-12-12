/**
 * CEU REQUIREMENTS + COMPLIANCE — the single place a credential's continuing
 * education requirement is interpreted.
 *
 * WORKSTREAM I. The portal used to hard-code 40 total / 3 Ethics / 3 Cultural
 * Diversity in four places (the admin Compliance screen, the member CEU
 * tracker, the renewals page, the reminder engine). Those numbers are the
 * COUNSELOR schedule; CPRS, CPRS-A and CCS are not counselors, and ABCAC has
 * not settled every figure. So the numbers now come from one row of
 * public.cert_schedules (migration 016, widened by 066) and every screen reads
 * them through this file.
 *
 * The important part is what happens when ABCAC has NOT set a number. A
 * requirement nobody has fixed is `null` here — never 0, never 40 — and
 * `status` comes back "unknown". An unknown requirement can never be met, so
 * `compliant` is false and no screen may print a figure for it; print
 * `requirementLabel(...)` ("not set") instead. The difference between "you
 * still owe 4 hours" and "ABCAC has not published this requirement" is the
 * difference between a member acting on real information and a member acting
 * on a number this repo invented.
 *
 * `confirmed` is the softer case: the row HAS numbers but they are a
 * placeholder this repo chose (migration 016 seeded CPRS at 20/2/2 with
 * "confirm against real schedule" in its own comment). Such a row still shows
 * its numbers — a live member is not helped by a blank screen — but labelled
 * provisional, so neither staff nor the member quotes it as final.
 */

/** The counselor schedule. Still the right answer for CAC / CADAC / AADC / CCJP / CPS. */
export const REQUIRED_TOTAL = 40;
export const REQUIRED_ETHICS = 3;
export const REQUIRED_CULTURAL = 3;

/**
 * Every CE category a member may file a record in. One list, used by the
 * member's submit form, the member's edit form and the assistant tool schema,
 * so adding a category is one line here.
 *
 * "Clinical Supervision" and "In-Service" were added for workstream I: a CCS
 * must document clinical-supervision CE specifically, and in-service training
 * is capped rather than unlimited for some credentials, so neither can be
 * filed as plain "General" and still be measured.
 */
export const CEU_CATEGORIES = [
  "General",
  "Ethics",
  "Cultural Diversity",
  "HIV/AIDS",
  "Clinical Supervision",
  "In-Service",
] as const;

export type CeuCategory = (typeof CEU_CATEGORIES)[number];

/** Category labels this module measures separately. */
export const CATEGORY_ETHICS = "Ethics";
export const CATEGORY_CULTURAL = "Cultural Diversity";
export const CATEGORY_CLINICAL_SUPERVISION = "Clinical Supervision";
export const CATEGORY_IN_SERVICE = "In-Service";

export interface CeuLike {
  hours: number | null;
  category: string | null;
  status: string | null;
}

/**
 * A credential's CEU requirement. `null` on any hours field means ABCAC has
 * not set that requirement — NOT that zero hours are needed.
 */
export interface CeuRequirements {
  /** Total CE hours per renewal cycle. */
  total: number | null;
  /** Ethics hours within the total. */
  ethics: number | null;
  /** Cultural Diversity hours within the total. */
  cultural: number | null;
  /** Clinical Supervision hours within the total. 0 = genuinely not required. */
  clinicalSupervision: number | null;
  /** Ceiling on in-service hours that may count toward the total; null = no ceiling. */
  inServiceMax: number | null;
  /** False while these numbers are a placeholder rather than an ABCAC figure. */
  confirmed: boolean;
}

/**
 * The counselor schedule, used when a caller measures against ABCAC's general
 * rule rather than one credential's row (and by the existing default-argument
 * callers). A credential with no schedule row does NOT get this — it gets
 * UNSET_REQUIREMENTS, because guessing is the bug this file exists to fix.
 */
export const DEFAULT_REQUIREMENTS: CeuRequirements = {
  total: REQUIRED_TOTAL,
  ethics: REQUIRED_ETHICS,
  cultural: REQUIRED_CULTURAL,
  clinicalSupervision: 0,
  inServiceMax: null,
  confirmed: true,
};

/** Nothing is known about this credential's CE requirement. */
export const UNSET_REQUIREMENTS: CeuRequirements = {
  total: null,
  ethics: null,
  cultural: null,
  clinicalSupervision: null,
  inServiceMax: null,
  confirmed: false,
};

/** What to print where a requirement has no number yet. */
export const REQUIREMENT_UNSET_LABEL = "not set";

/**
 * Print a requirement for a human. Use this everywhere instead of rendering
 * the field directly: `{requirements.total}` prints nothing for an unset
 * requirement, which reads as a broken page, and `?? 0` reads as "no hours
 * required" — the two failures this workstream exists to stop.
 */
export function requirementLabel(value: number | null): string {
  return value === null ? REQUIREMENT_UNSET_LABEL : String(value);
}

/** Shown in place of a progress figure when the requirement is unknown. */
export const REQUIREMENT_UNSET_NOTE =
  "ABCAC has not published this requirement yet, so your progress cannot be scored. Nothing is wrong with your record.";

/** Shown where a requirement exists but is a placeholder awaiting ABCAC. */
export const REQUIREMENT_PROVISIONAL_NOTE =
  "These hours are provisional pending ABCAC confirmation for this credential.";

/**
 * THE REINSTATEMENT REQUIREMENT IS UNANSWERED, AND THIS SENTENCE IS HOW THE
 * PORTAL SAYS SO.
 *
 * `cert_schedules` expresses exactly one CE requirement per credential: the
 * RENEWAL requirement (migration 016, widened by 066). Whether reinstating a
 * lapsed credential needs that same figure, more hours, fewer, or hours inside
 * some window, is not recorded anywhere in this repo and nothing in it confirms
 * or contradicts any answer. It is an ABCAC decision that has not been put to
 * the administrator.
 *
 * That matters more here than anywhere else on the CEU path. Roughly 144 of the
 * 260 live certifications are recorded EXPIRED — the legacy roster being
 * invited into the portal — so the expired branch is not an edge case, it is
 * most of the people reading this page. The page used to print the renewal
 * total as "the N-hour requirement for reinstating the credential you held",
 * which states as fact a number nobody has confirmed applies, to about 144 real
 * people, on the page they opened in order to reinstate.
 *
 * So the figure is still SHOWN — it is the only published requirement for that
 * credential and a blank screen helps nobody — but it is labelled as the
 * renewal schedule and this sentence says plainly that reinstatement is not
 * confirmed to be the same thing. Do not replace it with a number.
 *
 * WHAT ENCODING AN ANSWER WOULD NEED: a nullable column on
 * `public.cert_schedules` (say `ceu_reinstatement_total_required`, with the
 * per-category equivalents if they differ, plus its own
 * `ceu_reinstatement_confirmed` flag) added in a new numbered migration, seeded
 * per credential from ABCAC's own schedule; then `requirementsFromSchedule`
 * takes the member's standing and reads that column for an expired holder,
 * `null` continuing to mean "not set" exactly as it does today. Until that row
 * exists, an expired member reads this.
 */
export const REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE =
  "The hours above are the renewal requirement for the credential you held. ABCAC has not published a separate reinstatement requirement, so contact ABCAC to confirm what reinstating your credential needs before relying on this figure.";

/**
 * Shape of the public.cert_schedules columns this module reads. Every field is
 * optional because a caller may have selected only the columns 016 shipped:
 * a key that is ABSENT means "this query did not ask for the column" and keeps
 * the pre-066 behaviour, while a key that is present and `null` means "ABCAC
 * has not set this". Those two are deliberately not the same thing.
 */
export interface CeuScheduleColumns {
  ceu_total_required?: number | null;
  ceu_ethics_required?: number | null;
  ceu_cultural_required?: number | null;
  ceu_clinical_supervision_required?: number | null;
  ceu_in_service_max?: number | null;
  ceu_requirements_confirmed?: boolean | null;
}

/**
 * Build the requirement from a cert_schedules row.
 *
 * No row (the credential has no schedule) → nothing is known. Before 066 this
 * silently returned 40/3/3, which is how a CPRS-A holder came to be measured
 * against the counselor schedule.
 */
export function requirementsFromSchedule(
  schedule: CeuScheduleColumns | null | undefined,
): CeuRequirements {
  if (!schedule) return UNSET_REQUIREMENTS;
  return {
    total: schedule.ceu_total_required ?? null,
    ethics: schedule.ceu_ethics_required ?? null,
    cultural: schedule.ceu_cultural_required ?? null,
    // Absent column (pre-066 select) → no supervisory requirement, as before.
    clinicalSupervision:
      schedule.ceu_clinical_supervision_required === undefined
        ? 0
        : schedule.ceu_clinical_supervision_required,
    inServiceMax: schedule.ceu_in_service_max ?? null,
    // Absent column → treat as confirmed, so a pre-066 select does not label
    // every credential provisional.
    confirmed:
      schedule.ceu_requirements_confirmed === undefined
        ? true
        : schedule.ceu_requirements_confirmed === true,
  };
}

/** Compliance verdict. "unknown" means a requirement has no number yet. */
export type ComplianceStatus = "compliant" | "behind" | "unknown";

export interface ComplianceResult {
  /** Approved hours counting toward the total (in-service hours over the cap excluded). */
  totalApproved: number;
  /** Approved hours in each measured category. */
  ethics: number;
  cultural: number;
  clinicalSupervision: number;
  inService: number;
  /** In-service hours that exceeded `inServiceMax` and therefore do not count. */
  inServiceExcluded: number;
  /** Hours still owed, or null when the requirement has no number yet. */
  remaining: number | null;
  ethicsRemaining: number | null;
  culturalRemaining: number | null;
  clinicalSupervisionRemaining: number | null;
  /** Progress toward the total, or null when the total is unknown. */
  percent: number | null;
  /** True only when every requirement has a number AND every one is met. */
  compliant: boolean;
  /** "unknown" wins over "behind": we cannot score what ABCAC has not set. */
  status: ComplianceStatus;
  /** False when these numbers are a placeholder awaiting ABCAC. */
  requirementsConfirmed: boolean;
  /** Human names of the requirements with no number yet; empty when all known. */
  unknownRequirements: string[];
  /** The requirements this result was computed against (echoed for the UI). */
  requiredTotal: number | null;
  requiredEthics: number | null;
  requiredCultural: number | null;
  requiredClinicalSupervision: number | null;
  inServiceMax: number | null;
}

function sumHours(records: CeuLike[], category: string): number {
  return records
    .filter((r) => r.category === category)
    .reduce((s, r) => s + Number(r.hours ?? 0), 0);
}

/** null requirement → null remaining. "Unknown" is not "none left to do". */
function remainingFor(required: number | null, earned: number): number | null {
  return required === null ? null : Math.max(0, required - earned);
}

/**
 * Compute CEU renewal compliance.
 *
 * EVERY approved record counts, whatever its completion_date. The requirement
 * is written "per renewal cycle", so in principle hours earned in an earlier
 * cycle should not count toward this one — but WHICH cycle a record falls in
 * cannot be decided from what this repo holds. It would need the cycle's start
 * date, and `certifications` carries only `expiration_date`: for the ~144 live
 * certifications recorded expired there is no issue date, no last-renewal date
 * and no record of which cycle a member is now working toward. Guessing the
 * boundary would DISCARD hours a member really earned and had approved, which
 * is a worse failure than counting an old hour: it tells someone they are short
 * of hours they hold. So nothing is windowed here, and the cycle boundary is an
 * open question for the administrator alongside the reinstatement requirement.
 *
 * @param records       the member's CEU records (only `status === "approved"` count).
 * @param requirements  the credential's requirement, from
 *                      requirementsFromSchedule(findScheduleFor(...)). Defaults
 *                      to the counselor schedule so existing callers that
 *                      measure against ABCAC's general rule are unchanged.
 */
export function computeCompliance(
  records: CeuLike[],
  requirements: CeuRequirements = DEFAULT_REQUIREMENTS,
): ComplianceResult {
  const approved = records.filter((r) => r.status === "approved");

  const rawTotal = approved.reduce((s, r) => s + Number(r.hours ?? 0), 0);
  const ethics = sumHours(approved, CATEGORY_ETHICS);
  const cultural = sumHours(approved, CATEGORY_CULTURAL);
  const clinicalSupervision = sumHours(approved, CATEGORY_CLINICAL_SUPERVISION);
  const inService = sumHours(approved, CATEGORY_IN_SERVICE);

  // A credential may cap how much in-service training counts (CPS: 20 of 40).
  // Hours over the cap stay on the member's record — they simply do not count
  // toward the total, so the tracker cannot overstate their progress.
  const inServiceExcluded =
    requirements.inServiceMax === null
      ? 0
      : Math.max(0, inService - requirements.inServiceMax);
  const totalApproved = rawTotal - inServiceExcluded;

  const unknownRequirements: string[] = [];
  if (requirements.total === null) unknownRequirements.push("total hours");
  if (requirements.ethics === null) unknownRequirements.push("Ethics hours");
  if (requirements.cultural === null) unknownRequirements.push("Cultural Diversity hours");
  if (requirements.clinicalSupervision === null)
    unknownRequirements.push("Clinical Supervision hours");

  const remaining = remainingFor(requirements.total, totalApproved);
  const ethicsRemaining = remainingFor(requirements.ethics, ethics);
  const culturalRemaining = remainingFor(requirements.cultural, cultural);
  const clinicalSupervisionRemaining = remainingFor(
    requirements.clinicalSupervision,
    clinicalSupervision,
  );

  const percent =
    requirements.total === null
      ? null
      : requirements.total > 0
        ? Math.min(100, Math.round((totalApproved / requirements.total) * 100))
        : 100;

  // Unknown is never compliant: a requirement ABCAC has not published cannot
  // have been met, so the member is told "not yet set", never "Compliant".
  const compliant =
    unknownRequirements.length === 0 &&
    remaining === 0 &&
    ethicsRemaining === 0 &&
    culturalRemaining === 0 &&
    clinicalSupervisionRemaining === 0;

  const status: ComplianceStatus =
    unknownRequirements.length > 0 ? "unknown" : compliant ? "compliant" : "behind";

  return {
    totalApproved,
    ethics,
    cultural,
    clinicalSupervision,
    inService,
    inServiceExcluded,
    remaining,
    ethicsRemaining,
    culturalRemaining,
    clinicalSupervisionRemaining,
    percent,
    compliant,
    status,
    requirementsConfirmed: requirements.confirmed,
    unknownRequirements,
    requiredTotal: requirements.total,
    requiredEthics: requirements.ethics,
    requiredCultural: requirements.cultural,
    requiredClinicalSupervision: requirements.clinicalSupervision,
    inServiceMax: requirements.inServiceMax,
  };
}

// ── Which of the member's credentials the requirement is read from ───────────
//
// WORKSTREAM I, part two. Every CEU surface picked its schedule row the same
// way: the soonest-expiring credential whose `status` is "active". That is
// right for a current holder and wrong for the two states ABCAC actually has
// most of. Of the 260 live certifications roughly 144 are recorded EXPIRED —
// the legacy roster now being invited into the portal — and those members were
// shown "ABCAC has not published this requirement yet" for a CAC, whose
// schedule has been published for years. The sentence is false, it tells the
// member to wait for ABCAC, and reinstating is exactly the thing they came to
// the portal to do.
//
// And a member with NO credential at all got the same sentence, which is also
// false: nothing is unpublished, they simply have nothing to renew yet.
//
// So the choice of row and the member's standing are decided HERE, once, and
// every surface reads both from this function. A revoked credential is never
// governing — its requirement is not the member's to meet.
export type CredentialStanding = "none" | "active" | "expired";

/** The fields this module needs off a `certifications` row. */
export interface CredentialLike {
  cert_type?: string | null;
  status?: string | null;
  expiration_date?: string | null;
}

export interface GoverningCredential {
  /** The credential whose cert_schedules row sets the requirement, or null. */
  credential: CredentialLike | null;
  /** Which of the three member states this is — drives the on-screen copy. */
  standing: CredentialStanding;
}

/** Credentials that can never set a renewal requirement for their holder. */
const NON_GOVERNING_STATUSES = new Set(["revoked"]);

function expiryTime(c: CredentialLike): number {
  const value = c.expiration_date;
  if (!value) return Number.NaN;
  const time = new Date(value.length <= 10 ? `${value}T00:00:00Z` : value).getTime();
  return Number.isNaN(time) ? Number.NaN : time;
}

/** Soonest-expiring first; a credential with no expiration date sorts last. */
function bySoonestExpiry(a: CredentialLike, b: CredentialLike): number {
  const aT = expiryTime(a);
  const bT = expiryTime(b);
  return (Number.isNaN(aT) ? Infinity : aT) - (Number.isNaN(bT) ? Infinity : bT);
}

/**
 * Pick the credential whose CE schedule governs this member, and say which of
 * the three member states they are in.
 *
 * - An ACTIVE credential governs; where there are several, the soonest-expiring
 *   one does (that is the next renewal the member has to be ready for).
 * - With no active credential, the most recently expired one still governs:
 *   ABCAC has published its schedule, so the member can see what reinstating
 *   costs them instead of a sentence blaming ABCAC.
 * - With nothing on file, nothing governs and the caller must say so — not
 *   "requirement not published".
 */
export function governingCredential(certs: CredentialLike[]): GoverningCredential {
  const usable = certs.filter(
    (c) => c && !NON_GOVERNING_STATUSES.has(String(c.status ?? "").toLowerCase()),
  );
  const active = usable.filter((c) => c.status === "active");
  if (active.length > 0) {
    return { credential: active.slice().sort(bySoonestExpiry)[0], standing: "active" };
  }
  // Most recently expired first: their latest credential, not their first.
  const former = usable.slice().sort(bySoonestExpiry).reverse();
  if (former.length > 0) return { credential: former[0], standing: "expired" };
  return { credential: null, standing: "none" };
}

/**
 * The sentence to print in place of a progress figure, by member standing.
 * `REQUIREMENT_UNSET_NOTE` is only correct for a member who HOLDS a credential
 * whose requirement ABCAC has not set; the other two states need their own
 * sentence, and this is the one place they are written.
 */
export function standingNote(standing: CredentialStanding): string {
  if (standing === "none") {
    return "You do not hold an ABCAC credential yet, so there is no renewal requirement to track. Hours you log now are kept on your record and count once your credential is issued.";
  }
  if (standing === "expired") {
    // NOT "so you can see what reinstating it needs" — see
    // REINSTATEMENT_REQUIREMENT_UNCONFIRMED_NOTE above. What is measured here
    // is the RENEWAL schedule, which is the only figure ABCAC has published;
    // whether reinstatement asks for the same hours is unanswered, and a
    // caller showing this to an expired holder prints that note alongside.
    return "Your ABCAC credential has expired. The hours below are measured against the renewal schedule published for the credential you held.";
  }
  return REQUIREMENT_UNSET_NOTE;
}

// ── The fourth state: the read itself did not answer ─────────────────────────
//
// The three sentences above are each TRUE of a member in one of the three
// states, and every one of them is a claim — about what ABCAC has published,
// or about what the member holds. None of them may be printed when the reads
// that decide WHICH state this is never answered.
//
// supabase-js RESOLVES a failed query. A `cert_schedules` read that comes back
// `{ data: null, error }` leaves the caller's schedule list `[]`, which is
// byte-for-byte what "ABCAC has published no schedule" looks like, so
// `computeCompliance` reports status "unknown" and the CEU surfaces printed
// "ABCAC has not published the renewal requirement for your credential yet" —
// directly above their own banner admitting the page could not be read.
//
// An earlier version of this comment went further and said that migration 066
// is unapplied in production, so that read fails on every request and this is
// the sentence members read today. That was an INFERENCE from the migration
// file and it is FALSE. A read-only probe of production's REST schema settled
// it: 066 is applied, and all three CEU columns plus the whole
// CERT_SCHEDULE_SELECT answer 200. The probe was calibrated before it was
// trusted, because a wrong method here reads as a wrong answer: a missing
// column answers 400 (42703), a missing table 404 (PGRST205), a real one 200.
//
// Which does not weaken the fourth state, because an outstanding migration was
// never the reason for it. The reason is that the EMPTINESS OF THE DATA cannot
// tell these states apart, whatever the schema happens to be on any given day.
// A dropped connection, a statement timeout, an RLS policy change, a column a
// later migration adds, a transient 5xx — every one of them arrives in exactly
// the shape a genuinely unscheduled credential arrives in. A design that were
// only correct while one migration stayed outstanding would deserve deleting
// once it landed; this one does not, and nothing below should be re-derived
// from the state of the production schema.
//
// A failed `certifications` read does the same thing one step earlier:
// `governingCredential([])` reports standing "none", and the page tells a CAC
// holder they do not hold an ABCAC credential yet.
//
// So the failure is named here as a fourth claim, it OUTRANKS the other three,
// and it asserts nothing. Callers derive it from whether their reads reported
// an error — never from the emptiness of the data, which is exactly the signal
// that cannot tell these states apart.

/**
 * Which claim about a member's CE requirement a surface is entitled to make.
 *
 * - "unavailable"   — a read failed. Assert nothing; print no score.
 * - "no-credential" — nothing on file. Nothing to renew yet.
 * - "unpublished"   — they hold a credential whose requirement ABCAC has not set.
 * - "published"     — there is a real figure to measure against.
 */
export type RequirementClaim = "unavailable" | "no-credential" | "unpublished" | "published";

export interface RequirementClaimInput {
  /** True when ANY read the claim depends on reported an error. */
  readFailed: boolean;
  /** From governingCredential() — meaningless when `readFailed`. */
  standing: CredentialStanding;
  /** From computeCompliance() — meaningless when `readFailed`. */
  status: ComplianceStatus;
}

export function requirementClaim(input: RequirementClaimInput): RequirementClaim {
  // First, because `standing` and `status` are both derived from the reads that
  // failed: an empty list is not evidence of anything.
  if (input.readFailed) return "unavailable";
  if (input.standing === "none") return "no-credential";
  if (input.status === "unknown") return "unpublished";
  return "published";
}

/** True only where a printed figure would be a real score rather than a 0. */
export function claimIsScored(claim: RequirementClaim): boolean {
  return claim === "published";
}

/**
 * Printed in place of the requirement when the read failed.
 *
 * It names the two claims it is REFUSING to make, because the member has just
 * been shown an empty-looking page and both of the false readings are the
 * plausible ones. Compare /account/certifications: "This is not a statement
 * that ABCAC has issued you none."
 */
export const REQUIREMENT_UNAVAILABLE_NOTE =
  "We could not load your CEU requirement just now, so nothing on this page is scored. That is not a statement that ABCAC has published no requirement, or that you hold no credential — your logged hours are safe on your record. Refresh in a moment.";

/** Printed where a list of the member's credentials could not be read. */
export const CREDENTIALS_UNAVAILABLE_NOTE =
  "We could not load your certifications just now, so none are listed here. That is not a statement that you hold none — refresh in a moment.";

/** Short label for a figure or badge that has no readable value. */
export const REQUIREMENT_UNAVAILABLE_LABEL = "Could not be loaded";

/**
 * Printed as the "Earn your CEUs" step's detail when the requirement could not
 * be READ (src/lib/member-plan.ts), in place of the sentence that blames ABCAC
 * for not publishing one.
 *
 * Why this is not REQUIREMENT_UNAVAILABLE_NOTE: that note is scoped to the page
 * it sits on ("nothing on this page is scored", "refresh in a moment"), and the
 * plan is read back in two places that have no page to refresh — the
 * member-facing assistant speaks it aloud (lib/assistant/member-tools.ts) and
 * the staff console mirrors it (admin/members/[id]). Same refusal, named the
 * same way, surface-neutral. Still no figure in it: the step prints the
 * member's OWN approved hours immediately before this, and nothing else.
 */
export const REQUIREMENT_UNAVAILABLE_PLAN_NOTE =
  "ABCAC's renewal requirement for your credential could not be loaded just now, so your hours are recorded but not scored. That is not a statement that ABCAC has published no requirement — try again in a moment.";

/**
 * Spoken or printed where the member's OWN CEU records could not be read.
 *
 * `(ceus as CeuLike[]) ?? []` turns an unreadable `ceu_records` into an empty
 * one, and every figure downstream of it then reads 0 — "you have 0 approved
 * hours" said to a member holding dozens, which is the hours-side twin of
 * CREDENTIALS_UNAVAILABLE_NOTE's false reading. Named here, beside the other
 * three refusals, and worded surface-neutrally because the member-facing
 * assistant says it aloud where there is no page to refresh.
 */
export const CEU_HOURS_UNAVAILABLE_NOTE =
  "Your CEU records could not be loaded just now, so no hours are reported here. That is not a statement that you have logged none — try again in a moment.";

/**
 * The STAFF-facing refusal, for the admin planning tools
 * (lib/assistant/planning-tools.ts), where the reader is ABCAC rather than the
 * member.
 *
 * Why it is not one of the member notes above: those speak to the member about
 * their own record ("your hours are recorded but not scored"). The planning
 * step they replace speaks to staff about ABCAC's own configuration, and told
 * them to go and set figures that are almost certainly already set — a failed
 * CERT_SCHEDULE_SELECT reads exactly like a schedule nobody has filled in, on
 * rows that are in fact fully populated. (Not because migration 066 is
 * outstanding: it is applied. See "The fourth state" above for the measurement
 * that settled that, and for why the design does not depend on it.) So this
 * sentence refuses that instruction by name, the way
 * REQUIREMENT_UNAVAILABLE_NOTE refuses its own two false readings, and it
 * quotes no figure: nothing on a failed read is scored.
 *
 * Not REQUIREMENT_UNAVAILABLE_STAFF_NOTE either (#236, the staff console's CEU
 * card): that one is this sentence's sibling and refuses the same two actions,
 * but it is written for a SCREEN — "the hours above are shown unscored",
 * "Reload in a moment" — and a plan has neither. Same refusal, named per
 * surface, which is how the three member notes above are organised too.
 */
export const REQUIREMENT_UNAVAILABLE_PLANNING_NOTE =
  "ABCAC's own CEU requirement for this credential could not be read just now, so renewal readiness is not scored in this plan. That is not a statement that the figures are missing from Admin → Cert Schedules — do not re-enter them on the strength of this step. Build the plan again in a moment.";

/**
 * Printed in the STAFF console's CEU card when the requirement read failed
 * (src/app/(admin)/admin/members/[id]/page.tsx).
 *
 * Why none of the three notes above fits. All of them address the MEMBER in the
 * second person — "your CEU requirement", "your credential", "your logged hours
 * are safe on your record". Printed in the staff console they would read as a
 * claim about the staff member's own credential, and REQUIREMENT_UNAVAILABLE_NOTE
 * additionally promises "nothing on this page is scored", which is false on a
 * page that also scores payments, documents and applications.
 *
 * What this one has to do that none of them does: staff can ACT on the false
 * reading. The branch it replaces sent them to /admin/schedules to enter
 * figures that are probably already there, so the two actions the fault invites
 * — overwriting a correct schedule row, and telling a member their credential
 * carries no requirement — are named and refused here. No figure appears in it;
 * the card prints the member's own approved hours beside it, and those read fine.
 */
export const REQUIREMENT_UNAVAILABLE_STAFF_NOTE =
  "This member's renewal requirement could not be loaded just now, so the hours above are shown unscored. That is not a statement that ABCAC has published no requirement for this credential — do not edit the schedule, and do not tell the member their credential has no requirement, on the strength of this screen. Reload in a moment.";
