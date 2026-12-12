/**
 * WHERE A MEMBER STANDS — pure helpers for the account dashboard
 * (src/app/(portal)/account/page.tsx). No I/O.
 *
 * The dashboard speaks to four kinds of member: a holder of an active
 * credential, a former holder whose credential has expired, an exam candidate
 * and a new applicant. Only the first has a CEU cycle to complete and a "next
 * renewal" date. These helpers keep the "Next Renewal" card and the
 * "Your Certification Insights" block in step with the welcome banner and the
 * Next Steps plan (src/lib/member-plan.ts), which already tell a former holder
 * to start a renewal from the Certification tab.
 */
import { formatBusinessDate } from "@/lib/admin-reports";
import { TESTING_STATUS_LABELS } from "@/lib/testing-requests";

export type MemberStanding = "active" | "lapsed" | "none";

export interface StandingCert {
  status?: string | null;
  expiration_date?: string | null;
}

/**
 * "active" — holds at least one active credential.
 * "lapsed" — no active credential, and either an expired one on file or a
 *            profile marked former_holder (legacy import).
 * "none"   — never certified here: an applicant or exam candidate.
 */
export function memberStanding(
  certifications: readonly StandingCert[] | null | undefined,
  profileCertStatus?: string | null,
): MemberStanding {
  const certs = certifications ?? [];
  if (certs.some((c) => c.status === "active")) return "active";
  if (profileCertStatus === "former_holder" || certs.some((c) => c.status === "expired")) return "lapsed";
  return "none";
}

/** The most recent expiration date among the member's expired credentials, or null. */
export function lapsedExpiration(certifications: readonly StandingCert[] | null | undefined): string | null {
  const dates = (certifications ?? [])
    .filter((c) => c.status === "expired" && c.expiration_date)
    .map((c) => c.expiration_date as string)
    .sort();
  return dates.length > 0 ? dates[dates.length - 1] : null;
}

/**
 * Where a former holder renews / reinstates: the same place the banner and the Next Steps plan send them.
 * Pages that render this link open it on Recertification (certificationHubHref in
 * src/components/portal/certification-links.ts) so the member is not asked "Initial or Recertification?".
 */
export const RENEWAL_HREF = "/account/certification";

export interface NextRenewalCard {
  value: string;
  sub: string;
  /** Set when the card should take the member somewhere. */
  href?: string;
}

/**
 * The "Next Renewal" card.
 *
 * - Active credential with a date: the month it is due and the days left.
 * - Former holder: the credential is overdue for renewal, with a link to the
 *   Certification tab. Never "Apply for certification first" — the banner on
 *   the same page tells them to renew.
 * - Nobody certified yet: there is nothing to renew until they are.
 */
export function nextRenewalCard(input: {
  standing: MemberStanding;
  /** Soonest renewal of an active credential (schedule-aware), when one has a date. */
  primaryDue?: { date: string; days: number | null } | null;
  /** From lapsedExpiration(); used only for a former holder. */
  lapsedOn?: string | null;
}): NextRenewalCard {
  const { standing, primaryDue, lapsedOn } = input;
  if (standing === "active") {
    if (!primaryDue) return { value: "—", sub: "No expiration set" };
    return {
      value: new Date(primaryDue.date).toLocaleDateString("en-US", { month: "short", year: "numeric" }),
      sub: primaryDue.days !== null && primaryDue.days > 0 ? `${primaryDue.days} days remaining` : "Past due",
    };
  }
  if (standing === "lapsed") {
    return {
      value: "Overdue",
      sub: lapsedOn
        ? `Expired ${formatBusinessDate(lapsedOn)} — start a renewal to reinstate`
        : "Certification expired — start a renewal to reinstate",
      href: RENEWAL_HREF,
    };
  }
  return { value: "—", sub: "Apply for certification first" };
}

export interface InsightNextStep {
  kind: "renew" | "exam" | "application" | "apply";
  /** One or two plain sentences. */
  text: string;
  href: string;
  /** Link text: a sentence without its full stop, shown right after `text`. */
  cta: string;
}

const APP_IN_PROGRESS = ["submitted", "in_review", "under_review", "pending_payment"];

/**
 * What the insights block says in place of CEU-cycle progress.
 *
 * Returns null for a holder of an active credential: they get the CEU cycle
 * insight. Everyone else has no cycle to complete, so they get the one next
 * step the dashboard already knows about:
 *
 *   former holder, nothing filed yet     → renew / reinstate
 *   exam request saved but not paid      → exam registration
 *   application saved as a draft         → finish and submit it
 *   application sent, not yet decided    → follow it under Applications
 *   exam request with ABCAC              → exam registration
 *   otherwise                            → start an application
 */
export function insightNextStep(input: {
  standing: MemberStanding;
  /** Status of the latest initial / renewal application, if any. */
  certApplicationStatus?: string | null;
  /** The member's exam pre-registration requests. */
  testingRequests?: readonly { status?: string | null }[] | null;
}): InsightNextStep | null {
  const { standing } = input;
  if (standing === "active") return null;

  const appStatus = (input.certApplicationStatus ?? "").trim().toLowerCase();
  const appDraft = appStatus === "draft";
  const appInProgress = APP_IN_PROGRESS.includes(appStatus);

  if (standing === "lapsed" && !appDraft && !appInProgress) {
    return {
      kind: "renew",
      text: "Your previous ABCAC credential has expired.",
      href: RENEWAL_HREF,
      cta: "Start a renewal from the Certification tab to reinstate it",
    };
  }

  const exams = (input.testingRequests ?? []).filter((r) => r?.status && r.status !== "cancelled");
  if (exams.some((r) => r.status === "awaiting_payment")) {
    return {
      kind: "exam",
      text: "Your exam registration is saved and awaiting payment. ABCAC starts your pre-registration once the fee is received.",
      href: "/account/testing",
      cta: "Go to exam registration",
    };
  }
  if (appDraft) {
    return {
      kind: "application",
      text: "You have a saved application that has not been sent to ABCAC yet. Finish and submit it when you are ready.",
      href: "/account/applications",
      cta: "Open your application",
    };
  }
  if (appInProgress) {
    return {
      kind: "application",
      text:
        standing === "lapsed"
          ? "Your renewal application is with ABCAC. You can follow its status under Applications."
          : "Your application is with ABCAC. You can follow its status under Applications.",
      href: "/account/applications",
      cta: "View your application",
    };
  }
  if (exams.length > 0) {
    const label = TESTING_STATUS_LABELS[exams[0].status as string];
    return {
      kind: "exam",
      text: `Your exam registration is on file${label ? ` — status: ${label}` : ""}. You can follow it under Exam Registration.`,
      href: "/account/testing",
      cta: "Go to exam registration",
    };
  }
  return {
    kind: "apply",
    text: "You do not hold an active ABCAC certification yet.",
    href: "/account/certification",
    cta: "Start an application from the Certification tab",
  };
}
