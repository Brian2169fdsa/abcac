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

/** The CEU compliance summary (subset of ComplianceResult from ceu-compliance). */
export interface PlanCeuCompliance {
  compliant: boolean;
  remaining: number;
  requiredTotal: number;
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
  /** Count of documents ABCAC has requested but not yet received. */
  missingDocuments: number;
  /** Lapsed credential holder (e.g. legacy import) — steer to renewal, not a new application. */
  formerHolder?: boolean;
  /**
   * Things ABCAC staff decided against that the member can act on (a CEU entry
   * or document that was not accepted, an application that was not approved).
   * Pass the dashboard's `buildDecisionActionItems()` result so Next Steps and
   * Action Items always agree on what counts and on the wording.
   */
  attentionItems?: PlanAttentionItem[];
  /** Invoices the member still owes (not paid, voided, refunded or disputed). */
  unpaidInvoices?: PlanUnpaidInvoices;
  /** Exam pre-registration requests that are saved but not paid yet. */
  examsAwaitingPayment?: number;
  /**
   * Whether card payment in the portal is switched on (`paymentsEnabled` in
   * feature-flags). When false the payment steps say the item is saved and
   * point to the page that explains paying offline, instead of "pay now".
   * Defaults to true.
   */
  onlinePaymentsOpen?: boolean;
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
  // `applications.status` values: the dashboard passes the latest application's
  // status straight through, so the real column values must be understood.
  | "under_review"
  | "pending_payment"
  | "rejected"
  | "approved"
  | "active";

/** Same shape as a dashboard Action Item (see account/staff-decisions.ts). */
export interface PlanAttentionItem {
  id: string;
  title: string;
  detail: string;
  href: string;
}

export interface PlanUnpaidInvoices {
  count: number;
  /** Sum of the unpaid invoices, in cents (0 when unknown). */
  totalCents: number;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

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
 *   3a. Anything staff sent back (rejected / needs-revision document, rejected
 *       CEU entry, application not approved) — one step per Action Item
 *   3b. Pay an unpaid invoice / finish paying for an exam request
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
  // A saved draft has NOT been sent to ABCAC — never call it "under review".
  const appDraft = input.accountStatus === "draft";
  const appInProgress =
    input.accountStatus === "submitted" ||
    input.accountStatus === "in_review" ||
    input.accountStatus === "under_review" ||
    input.accountStatus === "pending_payment";
  const appRejected = input.accountStatus === "rejected";
  steps.push({
    id: "submit-application",
    title: appDone
      ? "Application approved"
      : appInProgress
        ? "Application under review"
        : appDraft
          ? "Finish and submit your application"
          : appRejected
            ? "Submit a new certification application"
            : "Submit your certification application",
    detail: appDone
      ? "Your certification application has been approved."
      : appInProgress
        ? "Your application is being reviewed by ABCAC. We'll let you know when it's approved."
        : appDraft
          ? "You have a saved draft that has not been sent to ABCAC yet. Open it, finish the forms and submit."
          : appRejected
            ? "Your last application was not approved. Read the reviewer note under Application Status, then start a new application when you are ready."
            : "Submit your initial certification application to get started.",
    status: appDone ? "done" : appInProgress || appDraft ? "in_progress" : "todo",
    href: appDone || appInProgress || appDraft ? "/account/applications" : "/account/certification",
    priority: "high",
  });
  }

  // 3 ─ Upload requested documents ────────────────────────────────────────────
  const docsDone = input.missingDocuments <= 0;
  steps.push({
    id: "upload-documents",
    title: docsDone
      ? "Required documents submitted"
      : `Upload ${input.missingDocuments} requested document${input.missingDocuments !== 1 ? "s" : ""}`,
    detail: docsDone
      ? "All requested documents are on file."
      : `ABCAC has requested ${input.missingDocuments} document${input.missingDocuments !== 1 ? "s" : ""}. Upload ${input.missingDocuments !== 1 ? "them" : "it"} to keep your certification moving.`,
    status: docsDone ? "done" : "todo",
    href: "/account/documents",
    priority: docsDone ? "low" : "high",
  });

  // 3a ─ Things ABCAC sent back ─────────────────────────────────────────────
  // One step per dashboard Action Item, with the same title, detail and link,
  // so the two lists can never disagree. Not shown at all when there are none
  // (these are exceptions, not a checklist line that is normally "done").
  const seenAttention = new Set<string>();
  for (const item of input.attentionItems ?? []) {
    if (!item || !item.id || !item.title || seenAttention.has(item.id)) continue;
    seenAttention.add(item.id);
    steps.push({
      id: item.id,
      title: item.title,
      detail: item.detail,
      status: "todo",
      href: item.href,
      priority: "high",
    });
  }

  // 3b ─ Money owed ──────────────────────────────────────────────────────────
  const paymentsOpen = input.onlinePaymentsOpen !== false;
  const invoiceCount = Math.max(0, Math.trunc(input.unpaidInvoices?.count ?? 0));
  if (invoiceCount > 0) {
    const total = Math.max(0, input.unpaidInvoices?.totalCents ?? 0);
    const owed = total > 0 ? ` (${dollars(total)} due)` : "";
    const many = invoiceCount !== 1;
    steps.push({
      id: "pay-invoices",
      title: `Pay ${invoiceCount} unpaid invoice${many ? "s" : ""}`,
      detail: paymentsOpen
        ? `You have ${invoiceCount} unpaid invoice${many ? "s" : ""}${owed}. Pay from Invoices & Receipts.`
        : `You have ${invoiceCount} unpaid invoice${many ? "s" : ""}${owed}. Online payment is not open yet — the Payments page explains how to pay by check or money order, and ABCAC staff will mark ${many ? "them" : "it"} paid.`,
      status: "todo",
      // While card payment is off the invoice list has no pay button; send the
      // member to the page that carries the offline-payment instructions.
      href: paymentsOpen ? "/account/invoices" : "/account/payments",
      priority: "high",
    });
  }
  const examCount = Math.max(0, Math.trunc(input.examsAwaitingPayment ?? 0));
  if (examCount > 0) {
    steps.push({
      id: "pay-exam-registration",
      title:
        examCount === 1
          ? "Complete payment for your exam registration"
          : `Complete payment for ${examCount} exam registrations`,
      detail: paymentsOpen
        ? "Your exam pre-registration is saved. ABCAC starts pre-registering you once the fee is paid — finish payment from Exam Registration."
        : "Your exam pre-registration is saved. Online payment is not open yet — Exam Registration explains how to pay by check or money order, and ABCAC staff will mark it paid and start your pre-registration.",
      // Saved and waiting on payment: started, not finished.
      status: "in_progress",
      href: "/account/testing",
      priority: "high",
    });
  }

  // 4 ─ Earn your CEUs ────────────────────────────────────────────────────────
  // Only relevant once the member holds an active credential to renew.
  if (active) {
    const ceu = input.ceuCompliance;
    const ceuDone = ceu.compliant;
    steps.push({
      id: "earn-ceus",
      title: ceuDone
        ? "CEU requirement met"
        : `Earn ${ceu.remaining} more CEU hour${ceu.remaining !== 1 ? "s" : ""}`,
      detail: ceuDone
        ? `You've completed your ${ceu.requiredTotal} required CEU hours.`
        : `You have ${ceu.totalApproved} of ${ceu.requiredTotal} required CEU hours. Log ${ceu.remaining} more approved hour${ceu.remaining !== 1 ? "s" : ""} to stay compliant.`,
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
