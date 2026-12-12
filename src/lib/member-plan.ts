/**
 * MEMBER NEXT-STEPS PLAN — pure, side-effect-free derivation logic.
 *
 * Given plain snapshots of a member's state (profile completeness, account
 * status, certifications, CEU compliance, missing documents), produce an
 * ordered list of guided "next steps" toward certification / renewal.
 *
 * Keep this deterministic and free of I/O so it stays trivially unit-testable.
 * Callers in the dashboard fetch the real Supabase rows and map them into the
 * plain `MemberPlanInput` shape below.
 */

import { REQUIREMENT_UNAVAILABLE_PLAN_NOTE } from "@/lib/ceu-compliance";

export type PlanStatus = "todo" | "in_progress" | "done";
export type PlanPriority = "high" | "medium" | "low";

export interface PlanStep {
  id: string;
  title: string;
  detail: string;
  /** ISO date string when this step has a hard deadline (renewals). */
  dueDate?: string;
  status: PlanStatus;
  href: string;
  priority: PlanPriority;
}

/** A single credential, reduced to the fields the plan cares about. */
export interface PlanCert {
  cert_type?: string | null;
  status?: string | null;
  /** ISO date (or schedule-derived next-due date). */
  expiration_date?: string | null;
}

/**
 * The CEU compliance summary (subset of ComplianceResult from ceu-compliance).
 * `remaining` / `requiredTotal` are null when ABCAC has not published this
 * credential's requirement — the plan then says so rather than naming a figure.
 *
 * THEY ARE ALSO NULL WHEN THE READ FAILED. supabase-js resolves a failed query
 * (`{ data: null, error }`, nothing thrown), so an unreadable `cert_schedules`
 * arrives here as an empty schedule list, `computeCompliance` reports status
 * "unknown", and these two fields come back null — identically to a credential
 * ABCAC genuinely has not scheduled. Nothing in this shape can tell the two
 * apart, which is why `ceuRequirementReadable` is passed in separately.
 */
export interface PlanCeuCompliance {
  compliant: boolean;
  remaining: number | null;
  requiredTotal: number | null;
  totalApproved: number;
}

export interface MemberPlanInput {
  /** Profile completeness, 0–100. */
  profileCompleteness: number;
  /** Member application/account status, e.g. "none" | "submitted" | "approved". */
  accountStatus: AccountStatus;
  /** The member's certifications. */
  certifications: PlanCert[];
  /** CEU compliance result (only meaningful once an active cert exists). */
  ceuCompliance: PlanCeuCompliance;
  /**
   * False when the caller's read of the CEU requirement (`cert_schedules`)
   * REPORTED AN ERROR. Derived from that error, never from the emptiness of the
   * data — an empty schedule list is exactly the signal that cannot distinguish
   * "ABCAC has not published it" from "nobody could read it".
   *
   * Defaults to TRUE, so a caller that does not pass it keeps the meaning it
   * had before: a null requirement is read as unpublished. Every caller that
   * CAN tell the difference passes it — see the `ceuUnreadable` branch below,
   * and `requirementClaim()` in lib/ceu-compliance, whose "unavailable"
   * outranks its other three claims for the same reason this one does.
   */
  ceuRequirementReadable?: boolean;
  /** Count of documents ABCAC has requested but not yet received. */
  missingDocuments: number;
  /**
   * Count of the member's own required-documents checklist that is still
   * outstanding (lib/document-checklist). Separate from `missingDocuments`:
   * staff may have raised no request at all while the checklist still needs
   * four items, which is how this step used to read "Required documents
   * submitted" on a dashboard whose Documents page said otherwise.
   */
  outstandingChecklistDocuments?: number;
  /** Lapsed credential holder (e.g. legacy import) — steer to renewal, not a new application. */
  formerHolder?: boolean;
  /** "Today" — injectable for deterministic tests. */
  asOf?: Date;
  /** Renewal-warning window in days (default 90). */
  renewalWindowDays?: number;
}

export type AccountStatus =
  | "none"
  | "draft"
  | "submitted"
  | "in_review"
  | "approved"
  | "active";

const PROFILE_THRESHOLD = 100;

function hasActiveCert(certs: PlanCert[]): boolean {
  return certs.some((c) => c.status === "active");
}

/** Earliest expiration date among active certs (ISO string), or null. */
function soonestExpiration(certs: PlanCert[]): string | null {
  const dates = certs
    .filter((c) => c.status === "active" && c.expiration_date)
    .map((c) => c.expiration_date as string)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  return dates[0] ?? null;
}

function daysUntil(iso: string, asOf: Date): number {
  return Math.ceil((new Date(iso).getTime() - asOf.getTime()) / 86_400_000);
}

/**
 * Build the ordered list of next steps for a member.
 *
 * Order (and the natural progression toward certification / renewal):
 *   1. Complete your profile
 *   2. Submit your application / get approved
 *   3. Upload requested documents
 *   4. Earn your CEUs (shows the shortfall)
 *   5. Renew before your credential expires
 *
 * Steps that are already satisfied are returned with status `"done"` so the UI
 * can render a full checklist. Steps that don't apply at all (e.g. no active
 * cert yet → no renewal step) are omitted.
 */
export function buildMemberPlan(input: MemberPlanInput): PlanStep[] {
  const asOf = input.asOf ?? new Date();
  const renewalWindow = input.renewalWindowDays ?? 90;
  const active = hasActiveCert(input.certifications);
  const steps: PlanStep[] = [];

  // 1 ─ Complete your profile ────────────────────────────────────────────────
  const profileDone = input.profileCompleteness >= PROFILE_THRESHOLD;
  steps.push({
    id: "complete-profile",
    title: "Complete your profile",
    detail: profileDone
      ? "Your profile is complete."
      : `Your profile is ${Math.round(input.profileCompleteness)}% complete. A full profile helps ABCAC process your applications faster.`,
    status: profileDone
      ? "done"
      : input.profileCompleteness > 0
        ? "in_progress"
        : "todo",
    href: "/account/profile",
    priority: "high",
  });

  // 2 ─ Submit application / get approved ─────────────────────────────────────
  // A former holder (lapsed credential, no active cert) is not a new applicant:
  // their next step is reinstating the credential, not an initial application.
  if (input.formerHolder && !active) {
    steps.push({
      id: "submit-application",
      title: "Renew your lapsed certification",
      detail:
        "Your previous ABCAC credential has expired. Start a renewal from the Certification tab to reinstate it.",
      status: "todo",
      href: "/account/certification",
      priority: "high",
    });
  } else {
  const appDone = active || input.accountStatus === "approved";
  const appInProgress =
    input.accountStatus === "submitted" ||
    input.accountStatus === "in_review" ||
    input.accountStatus === "draft";
  steps.push({
    id: "submit-application",
    title: active || input.accountStatus === "approved"
      ? "Application approved"
      : appInProgress
        ? "Application under review"
        : "Submit your certification application",
    detail: appDone
      ? "Your certification application has been approved."
      : appInProgress
        ? "Your application is being reviewed by ABCAC. We'll let you know when it's approved."
        : "Submit your initial certification application to get started.",
    status: appDone ? "done" : appInProgress ? "in_progress" : "todo",
    href: appDone ? "/account/applications" : "/account/apply",
    priority: "high",
  });
  }

  // 3 ─ Upload required / requested documents ─────────────────────────────────
  // Two sources of "still needed": documents staff explicitly requested, and
  // the member's own checklist. The step is only done when both are clear.
  const requested = Math.max(0, input.missingDocuments);
  const outstanding = Math.max(0, input.outstandingChecklistDocuments ?? 0);
  const docsDone = requested + outstanding <= 0;
  const plural = (n: number) => (n !== 1 ? "s" : "");
  steps.push({
    id: "upload-documents",
    title: docsDone
      ? "Required documents submitted"
      : requested > 0
        ? `Upload ${requested} requested document${plural(requested)}`
        : `Upload ${outstanding} required document${plural(outstanding)}`,
    detail: docsDone
      ? "All required documents are on file."
      : requested > 0
        ? `ABCAC has requested ${requested} document${plural(requested)}${outstanding > 0 ? `, and your checklist still needs ${outstanding}` : ""}. Upload ${requested !== 1 || outstanding > 0 ? "them" : "it"} to keep your certification moving.`
        : `Your document checklist still needs ${outstanding} item${plural(outstanding)}. Open Documents to see which.`,
    status: docsDone ? "done" : "todo",
    href: "/account/documents",
    priority: docsDone ? "low" : "high",
  });

  // 4 ─ Earn your CEUs ────────────────────────────────────────────────────────
  // Only relevant once the member holds an active credential to renew.
  if (active) {
    const ceu = input.ceuCompliance;
    // THE READ FAILURE OUTRANKS EVERYTHING ELSE THIS STEP COULD SAY.
    //
    // `remaining`/`requiredTotal` being null used to mean one thing here, and
    // this step stated it in ABCAC's own voice: "ABCAC has not published the
    // renewal requirement for your credential yet". It means two things, and
    // the other one is a database fault. Said to a member on a failed read,
    // that sentence reports a job ABCAC has not done for a job the portal
    // could not do — on the dashboard, in the staff console, and out of the
    // member-facing assistant's mouth.
    const ceuUnreadable = input.ceuRequirementReadable === false;
    // A requirement ABCAC has not published cannot be turned into "earn N more
    // hours". Say that plainly instead of inventing a target. Only reachable
    // once the requirement was actually READ.
    const ceuUnknown =
      !ceuUnreadable && (ceu.remaining === null || ceu.requiredTotal === null);
    // Not "met" on the strength of a read that failed. `compliant` is already
    // false for an unknown requirement (lib/ceu-compliance: "Unknown is never
    // compliant"), so this gate changes no reachable case today — it is here so
    // that a future `compliant` default cannot turn a fault into "done".
    const ceuDone = !ceuUnreadable && ceu.compliant;
    steps.push({
      id: "earn-ceus",
      // "Keep logging your CEU hours" is true whether the requirement is
      // unpublished or merely unreadable, and it names no target either way.
      title: ceuUnreadable || ceuUnknown
        ? "Keep logging your CEU hours"
        : ceuDone
          ? "CEU requirement met"
          : `Earn ${ceu.remaining} more CEU hour${ceu.remaining !== 1 ? "s" : ""}`,
      detail: ceuUnreadable
        ? `You have ${ceu.totalApproved} approved CEU hours on file. ${REQUIREMENT_UNAVAILABLE_PLAN_NOTE}`
        : ceuUnknown
          ? `You have ${ceu.totalApproved} approved CEU hours on file. ABCAC has not published the renewal requirement for your credential yet, so your hours are recorded but not scored.`
          : ceuDone
            ? `You've completed your ${ceu.requiredTotal} required CEU hours.`
            : `You have ${ceu.totalApproved} of ${ceu.requiredTotal} required CEU hours. Log ${ceu.remaining} more approved hour${ceu.remaining !== 1 ? "s" : ""} to stay compliant.`,
      // `status` tracks the member's OWN logging, which is the only thing this
      // step asks of them and the only thing still knowable when the
      // requirement is not: hours on file → "in progress", none → "to do".
      // It is never a claim about progress toward a figure — there is no figure
      // in the title or detail above to progress toward, and the badge the two
      // renderers print from it reads "In progress" / "To do" with no bar or
      // percentage (components/dashboard/next-steps.tsx,
      // components/admin/member-plan-panel.tsx). "Done" is gated above.
      status: ceuDone ? "done" : ceu.totalApproved > 0 ? "in_progress" : "todo",
      href: "/account/ceus",
      priority: ceuDone ? "low" : "medium",
    });
  }

  // 5 ─ Renew before expiration ───────────────────────────────────────────────
  const expiration = soonestExpiration(input.certifications);
  if (active && expiration) {
    const days = daysUntil(expiration, asOf);
    const overdue = days < 0;
    const dueSoon = days >= 0 && days <= renewalWindow;
    const detail = overdue
      ? "Your credential has lapsed. Renew now to restore your certification."
      : dueSoon
        ? `Your credential expires in ${days} day${days !== 1 ? "s" : ""}. Renew before it lapses.`
        : `Your credential is in good standing. Renew before it expires.`;
    steps.push({
      id: "renew-certification",
      title: overdue ? "Renew your lapsed credential" : "Renew your certification",
      detail,
      dueDate: expiration,
      // "done" doesn't apply to renewal — it's an ongoing obligation. Treat an
      // upcoming/overdue renewal as actionable, a far-off one as not-yet-started.
      status: overdue || dueSoon ? "in_progress" : "todo",
      href: "/account/certification",
      priority: overdue ? "high" : dueSoon ? "high" : "low",
    });
  }

  return steps;
}

/** True when every applicable step is done (used for the "all caught up" state). */
export function isPlanComplete(steps: PlanStep[]): boolean {
  return steps.length > 0 && steps.every((s) => s.status === "done");
}
