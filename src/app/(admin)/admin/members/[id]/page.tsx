import { optionalUserId } from "@/lib/auth/current-user";
import Link from "next/link";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  computeCompliance,
  requirementLabel,
  requirementsFromSchedule,
  REQUIREMENT_UNAVAILABLE_LABEL,
  REQUIREMENT_UNAVAILABLE_STAFF_NOTE,
} from "@/lib/ceu-compliance";
import { CERT_SCHEDULE_SELECT, type CertSchedule, findScheduleFor, computeDueFromExpiration } from "@/lib/schedules";
import { buildMemberPlan, type AccountStatus } from "@/lib/member-plan";
import { ViewFileButton } from "@/components/view-file-button";
import { AccountApprovalActions } from "@/components/admin/account-approval-actions";
import { MemberManage } from "@/components/admin/member-manage";

import { IssueCertForm, type RenewalCycleRead } from "@/components/admin/issue-cert-form";
import { memberPickerOptions } from "@/lib/member-picker";
import { ReviewActions } from "@/components/admin/review-actions";
import { countOutstandingRequiredDocuments, type ChecklistDocument } from "@/lib/document-checklist";
import { RequestReviewActions } from "@/components/admin/request-review-actions";
import { AppStatusControl } from "@/components/admin/app-status-control";
import { RequestDocumentForm } from "@/components/admin/request-document";
import { SendMessageForm } from "@/components/admin/send-message-form";
import { CreateInvoiceForm } from "@/components/admin/create-invoice-form";
import { MemberDetailSection, FieldGrid, DataTable } from "@/components/admin/member-detail-section";
import { MemberDocsPanel } from "@/components/admin/member-docs-panel";
import { MemberProgressPanel } from "@/components/admin/member-progress-panel";
import { MemberDuePanel } from "@/components/admin/member-due-panel";
import { CockpitQuickActions } from "@/components/admin/cockpit-quick-actions";
import { SendReminderButton } from "@/components/admin/send-reminder-button";
import { MemberTasksPanel, type MemberTask } from "@/components/admin/member-tasks-panel";
import { MemberInvoicesPanel } from "@/components/admin/member-invoices-panel";
import { MemberMessagesThread } from "@/components/admin/member-messages-thread";
import { MemberPlanPanel } from "@/components/admin/member-plan-panel";
import { RoleManager } from "@/components/admin/role-manager";
import { MemberProfileEdit } from "@/components/admin/member-profile-edit";
import { MemberNotifyPrefs } from "@/components/admin/member-notify-prefs";
import { MemberEmploymentManage } from "@/components/admin/member-employment-manage";
import { MemberOtherCertManage } from "@/components/admin/member-othercert-manage";
import { MemberCertManage } from "@/components/admin/member-cert-manage";
import { MemberApplicationReview } from "@/components/admin/member-application-review";
import { MemberInvoiceManage } from "@/components/admin/member-invoice-manage";
import { MemberSupervisionManage } from "@/components/admin/member-supervision-manage";
import { MemberAuthorizationManage } from "@/components/admin/member-authorization-manage";
import { isSuperadminRole, isPortalRole, type PortalRole } from "@/lib/auth/roles";
import { directoryListingLabel } from "@/lib/directory";
import { buildActivityFeed } from "@/lib/activity";
import { ActivityTimeline } from "@/components/activity-timeline";
import { computeRevenue, type PaymentFigureRow } from "@/lib/figures";
import { adminExclusionNote, adminPaymentFlag } from "@/lib/admin-payment-provenance";
import { PaymentProvenanceBadge } from "@/components/admin/payment-provenance-badge";
import { formatDate as fmt, formatDateTimeWithYear as fmtDT } from "@/lib/format";
import {
  ADMIN_CEU_HOURS_UNREADABLE_NOTE,
  emptyStateText,
  mergeUnreadable,
  safeListWithStatus,
  safeRowWithStatus,
  unreadableBanner,
  unreadableNotice,
} from "@/lib/admin-read-truth";

export const dynamic = "force-dynamic";

/** Prefix for every read's server-log line on this page. */
const READ_CONTEXT = "admin/members/[id]";

function money(c: number | null | undefined) {
  return "$" + ((c ?? 0) / 100).toFixed(2);
}
function cap(s: string | null | undefined) {
  return (s ?? "—").replace(/_/g, " ");
}

/**
 * A read that did not answer, said out loud where the claim would have gone.
 *
 * Amber, because in this repo a load fault is amber and an absence is slate or
 * red (src/app/(portal)/account/certification-sync/page.tsx, and the
 * directory's own failed-read empty state in components/admin/member-list-
 * table.tsx). It renders only when something actually failed, so an
 * all-answered page carries none of this palette at all.
 */
function LoadNotice({ text }: { text: string }) {
  return (
    <p className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
      {text}
    </p>
  );
}

function StatusBadge({ status }: { status: string | null | undefined }) {
  const s = (status ?? "").toLowerCase();
  const tone =
    s === "approved" || s === "active" || s === "paid" || s === "completed" || s === "verified" || s === "fulfilled"
      ? "bg-green-100 text-green-800"
      : s === "rejected" || s === "not_verified" || s === "expired"
        ? "bg-red-100 text-red-700"
        : "bg-amber-100 text-amber-800";
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${tone}`}>
      {cap(status) || "—"}
    </span>
  );
}

export default async function MemberDetailPage({ params }: { params: { id: string } }) {
  const sb = createSupabaseServerClient();
  const memberId = params.id;

  // THE 404 WAS A READ FAILURE. `maybeSingle()` answers `data: null, error:
  // null` for "no such member" and `data: null, error` for "nobody could read
  // the row", and the old `safeOne` collapsed both to null — so a refused or
  // failed `profiles` read rendered Next's not-found page for one of 288 real
  // members. Bound here, the two are separate: a genuinely missing row is
  // still a 404, and a read that did not answer says so instead.
  const profileRead = await safeRowWithStatus<any>(
    sb.from("profiles").select("*").eq("id", memberId).maybeSingle(),
    "profiles",
    READ_CONTEXT,
  );
  if (profileRead.readFailed) {
    return (
      <>
        <div className="mb-4">
          <Link href="/admin/members" className="text-sm font-semibold text-brand hover:text-brand-600">← Back to members</Link>
        </div>
        <h1 className="mb-4 text-2xl font-bold">Member record</h1>
        <LoadNotice
          text={
            "This member's record could not be read just now, so none of it is shown. " +
            "That is not a statement that there is no such member, and nothing has been lost. " +
            "Reload in a moment. The detail is in the server log."
          }
        />
      </>
    );
  }
  const profile = profileRead.row;
  if (!profile) notFound();

  // Determine the signed-in admin's own role to gate role management. Only the
  // superadmin "god account" may change portal roles; the server action
  // re-checks this regardless, so this boolean is purely a UI gate.
  //
  // The gate stays CLOSED when this read fails — fail-closed is right for an
  // authorization boundary — but a closed gate over an unreadable role is not
  // "you are not a superadmin", so the section says which it is rather than
  // vanishing silently.
  const viewerId = optionalUserId();
  const viewerRead = viewerId
    ? await safeRowWithStatus<any>(
        sb.from("profiles").select("portal_role").eq("id", viewerId).maybeSingle(),
        "profiles:viewer",
        READ_CONTEXT,
      )
    : { row: null, unreadable: [] as string[], readFailed: false };
  const canManageRoles = isSuperadminRole(viewerRead.row?.portal_role);
  const memberRole: PortalRole = isPortalRole(profile.portal_role)
    ? profile.portal_role
    : "member";

  // EVERY member surface, each read WITH whether it answered.
  //
  // These were twenty `safeList()` calls that returned [] for an empty table
  // and [] for a failed query alike — supabase-js resolves a failed read with
  // `{ data: null, error }` and throws nothing, so every one of them rendered
  // "No certifications issued." / "No payments recorded." / "Nothing due" over
  // a table the page had not been able to read. Each read now carries its own
  // `unreadable` key, they are merged below, and every section that would have
  // printed an empty state or a zero consults that list first.
  const [
    employmentRead,
    certsRead,
    otherCertsRead,
    ceuRecordsRead,
    documentsRead,
    docRequestsRead,
    applicationsRead,
    paymentsRead,
    supervisionAsSupervisorRead,
    supervisionAsMemberRead,
    supervisionAuthorizationsRead,
    nameChangesRead,
    verificationsRead,
    reciprocityRead,
    messagesRead,
    invoicesRead,
    schedulesRead,
    tasksRead,
  ] = await Promise.all([
    safeListWithStatus<any>(sb.from("employment_records").select("*").eq("member_id", memberId).order("start_date", { ascending: false }), "employment_records", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("certifications").select("*").eq("member_id", memberId).order("issued_date", { ascending: false }), "certifications", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("other_certifications").select("*").eq("member_id", memberId).order("issued_date", { ascending: false }), "other_certifications", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("ceu_records").select("*").eq("member_id", memberId).order("completion_date", { ascending: false }), "ceu_records", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("documents").select("*").eq("member_id", memberId).order("uploaded_at", { ascending: false }), "documents", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("document_requests").select("*").eq("member_id", memberId).order("created_at", { ascending: false }), "document_requests", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("applications").select("*").eq("member_id", memberId).order("submitted_at", { ascending: false }), "applications", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("payments").select("*").eq("member_id", memberId).order("created_at", { ascending: false }), "payments", READ_CONTEXT),
    // Supervision records are keyed on supervisor_id (this member supervising
    // others)… and read again below where the member is the linked supervisee.
    // TWO keys for ONE table, because the two sections are separate claims:
    // "No supervision provided." and "Not recorded as a supervisee." are
    // different sentences and either read can fail on its own.
    safeListWithStatus<any>(sb.from("supervision_records").select("*, supervisor:supervisor_id(first_name,last_name,email)").eq("supervisor_id", memberId).order("start_date", { ascending: false }), "supervision_records", READ_CONTEXT),
    // …and, since migration 023, where the member is the linked supervisee.
    safeListWithStatus<any>(sb.from("supervision_records").select("*, supervisor:supervisor_id(first_name,last_name,email)").eq("supervisee_member_id", memberId).order("start_date", { ascending: false }), "supervision_records:supervisee", READ_CONTEXT),
    // Optional table from a possible future migration.
    safeListWithStatus<any>(sb.from("supervision_authorizations").select("*").eq("member_id", memberId), "supervision_authorizations", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("name_change_requests").select("*").eq("member_id", memberId).order("submitted_at", { ascending: false }), "name_change_requests", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("verification_requests").select("*").eq("member_id", memberId).order("submitted_at", { ascending: false }), "verification_requests", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("reciprocity_requests").select("*").eq("member_id", memberId).order("submitted_at", { ascending: false }), "reciprocity_requests", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("messages").select("*").eq("member_id", memberId).order("created_at", { ascending: false }), "messages", READ_CONTEXT),
    safeListWithStatus<any>(sb.from("invoices").select("*").eq("member_id", memberId).order("created_at", { ascending: false }), "invoices", READ_CONTEXT),
    // Per-credential renewal rules (cert_schedules, migration 016). Read-only;
    // an empty table legitimately means the requirement is not published, so
    // this read's failure status is what keeps that sentence off the screen
    // when nobody could read the table at all.
    safeListWithStatus(
      sb
        .from("cert_schedules")
        .select(CERT_SCHEDULE_SELECT),
      "cert_schedules",
      READ_CONTEXT,
    ),
    // Per-member tasks (member_tasks) — the ClickUp replacement. Ordered so the
    // panel can re-sort; active-first by due date is finalized client-side.
    safeListWithStatus<any>(
      sb
        .from("member_tasks")
        .select("*")
        .eq("member_id", memberId)
        .order("due_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false }),
      "member_tasks",
      READ_CONTEXT,
    ),
  ]);

  // Member's notification preferences (admin can view + override). A null row
  // is "no row saved", which the panel renders as the schema defaults — a
  // reasonable thing to show, and a false one over a read that failed, because
  // staff can SAVE those defaults straight over the member's real opt-outs.
  const notifyPrefsRead = await safeRowWithStatus<any>(
    sb.from("notification_preferences").select("*").eq("member_id", memberId).maybeSingle(),
    "notification_preferences",
    READ_CONTEXT,
  );

  const employment = employmentRead.rows;
  const certs = certsRead.rows;
  const otherCerts = otherCertsRead.rows;
  const ceuRecords = ceuRecordsRead.rows;
  const documents = documentsRead.rows;
  const docRequests = docRequestsRead.rows;
  const applications = applicationsRead.rows;
  const payments = paymentsRead.rows;
  const supervisionAsSupervisor = supervisionAsSupervisorRead.rows;
  const supervisionAsMember = supervisionAsMemberRead.rows;
  const supervisionAuthorizations = supervisionAuthorizationsRead.rows;
  const nameChanges = nameChangesRead.rows;
  const verifications = verificationsRead.rows;
  const reciprocity = reciprocityRead.rows;
  const messages = messagesRead.rows;
  const invoices = invoicesRead.rows;
  const tasks = tasksRead.rows;
  const notifyPrefs = notifyPrefsRead.row;

  const schedules = schedulesRead.rows;
  /** The requirement table could not be READ — not "ABCAC has not set one". */
  const schedulesUnavailable = schedulesRead.readFailed;

  /**
   * EVERY surface whose read did not answer, in one machine-readable list.
   *
   * Always present, `[]` when all twenty-three reads answered. Built from the
   * read results rather than from twenty booleans, because a boolean that is
   * consulted in one place and forgotten in another is precisely how this page
   * came to hold a `readFailed` flag that only one of its many claims read.
   */
  const unreadable: string[] = mergeUnreadable(
    profileRead,
    viewerRead,
    employmentRead,
    certsRead,
    otherCertsRead,
    ceuRecordsRead,
    documentsRead,
    docRequestsRead,
    applicationsRead,
    paymentsRead,
    supervisionAsSupervisorRead,
    supervisionAsMemberRead,
    supervisionAuthorizationsRead,
    nameChangesRead,
    verificationsRead,
    reciprocityRead,
    messagesRead,
    invoicesRead,
    schedulesRead,
    tasksRead,
    notifyPrefsRead,
  );
  /** True when ANY of the named surfaces did not answer. */
  const cannotRead = (...keys: string[]) => keys.some((key) => unreadable.includes(key));
  /** The page-level banner, or null when everything answered. */
  const pageLoadNotice = unreadableBanner(unreadable);

  // HOW A SECTION CONSUMES THAT LIST. Every table below passes BOTH states:
  // `empty` is the ordinary copy for a member who genuinely has none, and
  // `loadError={unreadableNotice(unreadable, key)}` is the refusal for a read
  // that did not answer — null when it answered, which is DataTable's "say the
  // ordinary thing" signal. The refusal used to be handed down disguised as
  // `empty`, which put the right words in the wrong treatment: a reader saw
  // the ordinary muted empty-state cell and had only the banner at the top of
  // the page to tell them otherwise. It is amber now, where the empty state
  // would have been, because the right reaction to each is the opposite of the
  // other. `emptyStateText` remains for the activity feed, whose component
  // takes one string and no second state.

  /** The member's own logged hours are not facts when `ceu_records` failed. */
  const ceuHoursUnreadable = cannotRead("ceu_records");
  /**
   * The DENOMINATOR is unknowable from either side: an unreadable
   * `cert_schedules` has no figures in it, and an unreadable `certifications`
   * means the page does not know WHICH credential's figures to look up —
   * `findScheduleFor(schedules, null)` returns undefined, which downstream is
   * byte-for-byte "ABCAC has published nothing". Same precedence
   * `requirementClaim()` gives "unavailable" over "unpublished" in
   * lib/ceu-compliance.
   */
  const requirementUnreadable = schedulesUnavailable || cannotRead("certifications");
  /** Nothing in the CEU card is a score when either half could not be read. */
  const ceuCardUnreadable = requirementUnreadable || ceuHoursUnreadable;

  /**
   * The denominator for every CEU figure in the staff-facing card below.
   *
   * `requirementLabel(null)` prints "not set", which is an assertion about
   * ABCAC's own configuration. When the read FAILED that assertion is
   * unfounded — the schedule row may be there and correct — and it is the one
   * staff can act on wrongly, by retyping a figure that already exists. So
   * print an em dash instead: the dash says only that there is no figure here
   * to divide the hours by. The badge and the sentence below carry the reason.
   * Same choice the member's own dashboard already makes for its CEU tile
   * (src/app/(portal)/account/page.tsx), rather than a second spelling of it.
   */
  const requirementDenominator = (value: number | null) =>
    requirementUnreadable ? "—" : requirementLabel(value);

  /**
   * The NUMERATOR. `compliance.totalApproved` is 0 for a member with no
   * records and 0 for an unreadable `ceu_records`, and 0 printed next to a
   * published 40 is a finding staff act on: they score the renewal, and they
   * email the member asking for certificates that are already on file.
   */
  const earnedFigure = (value: number | null) =>
    ceuHoursUnreadable ? "—" : (value ?? "—");

  // CEU denominators come from the member's actual credential. Mirror the member
  // dashboard / CEU page: use the soonest-expiring active credential's schedule
  // when known, defaulting to 40/3/3 when no cert_schedules row matches.
  const primaryCredential = (certs as any[])
    .filter((c) => c.status === "active")
    .slice()
    .sort((a, b) => {
      const aD = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
      const bD = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
      return aD - bD;
    })[0]?.cert_type ?? null;
  const primarySchedule = findScheduleFor(schedules as CertSchedule[], primaryCredential);
  const requirements = requirementsFromSchedule(primarySchedule);

  // Approved initial/renewal applications with no certificate issued for them
  // yet (tracked via certifications.source_application_id, migration 049) —
  // surfaced as one-click "Issue" shortcuts on the form below.
  //
  // THE SHORTCUT IS WITHHELD WHEN EITHER SIDE IS UNREADABLE. It is a set
  // DIFFERENCE: an unreadable `certifications` makes `issuedApplicationIds`
  // empty, which does not read as "no certificates" here — it reads as "no
  // application has been issued yet", and the page then offers a one-click
  // Issue for a credential this member may already hold. That is a duplicate
  // certification, written from a read that never answered.
  const issuedApplicationIds = new Set(
    (certs as any[]).map((c) => c.source_application_id).filter((id): id is string => Boolean(id)),
  );
  const pendingIssuance = cannotRead("certifications", "applications")
    ? []
    : (applications as any[])
        .filter((a) => ["initial", "initial_certification", "renewal"].includes(a.app_type) && a.status === "approved" && a.cert_type && !issuedApplicationIds.has(a.id))
        .map((a) => ({ id: a.id as string, certType: a.cert_type as string, appType: a.app_type as string, reviewedAt: a.reviewed_at as string | null }));

  const scheduleMonths = Object.fromEntries(
    (schedules as CertSchedule[]).map((s) => [s.credential_type, s.renewal_cycle_months ?? 24]),
  ) as Record<string, number>;
  /**
   * THE RENEWAL CYCLE THE ISSUE FORM MAY PREFILL AN EXPIRATION DATE FROM —
   * carrying whether the table it came from answered.
   *
   * `scheduleMonths` alone is `{}` both when `cert_schedules` holds no rows and
   * when nobody could read it, and the form's `?? 24` could not tell those
   * apart: it filled the expiration date from a default cycle, staff confirmed
   * the certificate number and issued, and a real credential took an
   * expiration date computed from a guess — the date that then drives renewal
   * reminders, lapse calculations and CEU requirements. Worse than a missing
   * one, because nothing on the screen said it was invented.
   *
   * `schedulesRead.unreadable` is the house shape (lib/admin-read-truth):
   * `[]` when the read answered, `["cert_schedules"]` when it did not, always
   * present. Threaded as data rather than as a boolean the form has to
   * remember to look at. A credential ABCAC has genuinely published no cycle
   * for is untouched — it still gets the form's 24-month default.
   */
  const renewalCycle: RenewalCycleRead = {
    months: scheduleMonths,
    unreadable: schedulesRead.unreadable,
  };

  const compliance = computeCompliance(
    (ceuRecords as any[]).map((r) => ({ hours: r.hours ?? null, category: r.category ?? null, status: r.status ?? null })),
    requirements,
  );

  // ── Member's guided "Next Steps" plan ──────────────────────────────────────
  // Assemble the SAME input the member dashboard feeds buildMemberPlan() so the
  // admin sees exactly the plan the client is shown (read-only). Mirrors
  // src/app/(portal)/account/page.tsx.
  const profileFields = [
    profile.first_name,
    profile.last_name,
    profile.phone,
    profile.address_line1,
    profile.city,
    profile.state,
    profile.zip_code,
  ];
  const profileCompleteness = Math.round(
    (profileFields.filter((f) => f && String(f).trim()).length / profileFields.length) * 100,
  );
  const openDocRequests = (docRequests as any[]).filter((r) => r.status === "open").length;
  const activeCerts = (certs as any[]).filter((c) => c.status === "active");
  const latestApp = (applications as any[])[0];
  // For active certs, pass the schedule-aware next-due date (same date the
  // member's renewal step uses) so the plan lines up with their dashboard.
  const planCerts = (certs as any[]).map((c) => {
    const sched = findScheduleFor(schedules as CertSchedule[], c.cert_type);
    const nextDue =
      sched && c.expiration_date
        ? computeDueFromExpiration(sched, c.expiration_date).nextDueDate
        : c.expiration_date ?? null;
    return { cert_type: c.cert_type, status: c.status, expiration_date: nextDue };
  });
  const planAccountStatus: AccountStatus =
    activeCerts.length > 0 ? "active" : ((latestApp?.status as AccountStatus | undefined) ?? "none");
  const planSteps = buildMemberPlan({
    profileCompleteness,
    accountStatus: planAccountStatus,
    certifications: planCerts,
    ceuCompliance: compliance,
    // Same rule as the member's own dashboard: the step may not tell the
    // member (or the staff member reading their plan) that ABCAC has not
    // published a requirement this page failed to read.
    ceuRequirementReadable: !schedulesUnavailable,
    missingDocuments: openDocRequests,
    // Same checklist the member's own dashboard and Documents page show.
    outstandingChecklistDocuments: countOutstandingRequiredDocuments(
      documents as ChecklistDocument[],
      latestApp?.cert_type ?? null,
    ),
  });
  /**
   * EVERY read the plan is derived from. A plan is a list of instructions
   * ("Submit your application", "Required documents submitted") and each one
   * is a claim about a table: an unreadable `applications` makes the plan start
   * the member over from step one, and an unreadable `documents` marks their
   * checklist complete. There is no honest partial plan, so the panel is
   * replaced rather than filled in.
   */
  const planUnreadable = unreadableNotice(unreadable, [
    "certifications",
    "applications",
    "ceu_records",
    "documents",
    "document_requests",
  ]);

  // What this member's money totals left out, in one sentence. Built from the
  // same `computeRevenue` the "Total paid" tile below goes through
  // (`memberTotalPaidCents` → `computeRevenue`), so the prose and the number
  // cannot drift. THE reason this exists: the member's own /account/invoices
  // omits fabricated rows and keeps unidentified ones, while revenue admits
  // only "stripe" — so an admin screen and a member screen can legitimately
  // show different numbers for one member, and neither may do so silently.
  // See src/lib/admin-payment-provenance.ts.
  //
  // An unreadable `payments` has nothing to say about what the totals left
  // out, so the note is withheld rather than computed from no rows: "Any row
  // Stripe cannot account for is labelled" over an unread table is the same
  // false reassurance as an empty list.
  const paymentsUnreadable = unreadableNotice(unreadable, "payments");
  const memberPaymentExclusionNote = paymentsUnreadable
    ? null
    : adminExclusionNote(computeRevenue(payments as PaymentFigureRow[]));

  const fullName = [profile.first_name, profile.middle_name, profile.last_name].filter(Boolean).join(" ") || "—";

  // A single-member option for the preselected scoped forms.
  // Same label rule as the multi-member pickers (@/lib/member-picker), so a
  // profile with no email reads "(no email on file)" rather than "Name ()".
  const memberOption = memberPickerOptions([{ ...profile, id: memberId }]);

  // Unified, newest-first activity feed across this member's surfaces. Reuses the
  // already-fetched rows (no new queries); mapped to the lib's source keys.
  const activityFeed = buildActivityFeed(
    {
      applications,
      certifications: certs,
      payments,
      invoices,
      ceuRecords,
      documents,
      documentRequests: docRequests,
      messages,
      nameChangeRequests: nameChanges,
      reciprocityRequests: reciprocity,
    },
    { limit: 40 },
  );
  /**
   * The feed's ten sources. Unlike the plan, a partial feed is still useful —
   * it is explicitly "recent activity", not a complete history — so the events
   * that DID read are kept and the notice names what is missing from them.
   * What must not survive is "No recorded activity for this member." over a
   * feed assembled from reads that failed, which is handled by the empty text.
   */
  const ACTIVITY_SOURCES = [
    "applications",
    "certifications",
    "payments",
    "invoices",
    "ceu_records",
    "documents",
    "document_requests",
    "messages",
    "name_change_requests",
    "reciprocity_requests",
  ];
  const activityUnreadable = unreadableNotice(unreadable, ACTIVITY_SOURCES);

  /** Section-level refusals, one per claim the cockpit panels make. */
  const progressUnreadable = unreadableNotice(unreadable, [
    "certifications",
    "ceu_records",
    "applications",
  ]);
  const dueUnreadable = unreadableNotice(unreadable, [
    "certifications",
    "document_requests",
    "ceu_records",
    "applications",
  ]);
  const docsPanelUnreadable = unreadableNotice(unreadable, "documents");
  const certsUnreadable = unreadableNotice(unreadable, "certifications");
  const otherCertsUnreadable = unreadableNotice(unreadable, "other_certifications");
  const tasksUnreadable = unreadableNotice(unreadable, "member_tasks");
  const notifyUnreadable = unreadableNotice(unreadable, "notification_preferences");
  const messagesPanelUnreadable = unreadableNotice(unreadable, "messages");
  const invoicesPanelUnreadable = unreadableNotice(unreadable, ["invoices", "payments"]);
  const authorizationsUnreadable = unreadableNotice(unreadable, "supervision_authorizations");

  return (
    <>
      <div className="mb-4">
        <Link href="/admin/members" className="text-sm font-semibold text-brand hover:text-brand-600">← Back to members</Link>
      </div>

      {/* WHAT THIS PAGE COULD NOT SEE, said once at the top. The per-section
          refusals below tell a reader who is looking at that section; this
          tells the one who opened the page to answer a single question and may
          never scroll as far as the section that failed. */}
      {pageLoadNotice && (
        <div className="mb-6">
          <LoadNotice text={pageLoadNotice} />
        </div>
      )}

      {/* 1. Header + account/role controls */}
      <div className="mb-8 rounded-xl border border-line bg-surface p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">{fullName}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span>{profile.email ?? "—"}</span>
              <span>{profile.phone ?? "—"}</span>
              <span>Joined {fmt(profile.created_at)}</span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border border-line px-2 py-0.5 capitalize text-muted">Cert: {cap(profile.cert_status)}</span>
              <StatusBadge status={profile.account_status} />
              <span className="rounded-full border border-line px-2 py-0.5 capitalize text-muted">Role: {cap(profile.portal_role)}</span>
              <span
                className={`rounded-full px-2 py-0.5 font-semibold ${
                  profile.directory_opt_out
                    ? "bg-amber-100 text-amber-800"
                    : "bg-green-100 text-green-800"
                }`}
              >
                Public directory: {directoryListingLabel(profile.directory_opt_out)}
              </span>
            </div>
          </div>
          <div className="flex flex-col items-end gap-3">
            {profile.account_status === "pending" && (
              <div>
                <div className="mb-1 text-right text-xs font-semibold uppercase tracking-wide text-muted">Account review</div>
                <AccountApprovalActions memberId={memberId} />
              </div>
            )}
            <div>
              <div className="mb-1 text-right text-xs font-semibold uppercase tracking-wide text-muted">Status / role</div>
              <MemberManage id={memberId} accountStatus={profile.account_status} />
            </div>
          </div>
        </div>
        {profile.account_review_notes && (
          <p className="mt-4 rounded-lg border border-line bg-bg p-3 text-sm text-muted">
            <span className="font-semibold text-ink">Review notes:</span> {profile.account_review_notes}
          </p>
        )}
      </div>

      {/* 1.5 Client-management cockpit — progress, what's due, and docs at a glance */}
      <MemberDetailSection
        title="Client Cockpit"
        description="Everything the owner used to track in ClickUp — this member's standing, what's due, and their documents — all from Supabase."
      >
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Same read-failure signal the CEU card below consumes. Without it
              this panel's CEU tile read "0 / not set hrs" under "Requirement
              not set by ABCAC", contradicting the card's own amber "Could not
              be loaded" badge a few hundred pixels further down.

              Its OTHER tiles are claims about three more tables — credential
              "None", application standing "None", hours earned — and "None"
              over an unreadable `certifications` is the identical defect one
              tile along. There is no honest partial panel, so it is replaced. */}
          {progressUnreadable ? (
            <LoadNotice text={progressUnreadable} />
          ) : (
            <MemberProgressPanel
              certs={certs as any[]}
              compliance={compliance}
              applications={applications as any[]}
              requirementReadable={!schedulesUnavailable}
            />
          )}
          {/* "Nothing due — this member is all caught up." is the most
              actionable sentence on this page, and four separate reads decide
              it. Printed over any one of them having failed, it is how a
              lapsing credential and an unanswered document request go unseen. */}
          {dueUnreadable ? (
            <LoadNotice text={dueUnreadable} />
          ) : (
            <MemberDuePanel
              certs={certs as any[]}
              docRequests={docRequests as any[]}
              ceuRecords={ceuRecords as any[]}
              applications={applications as any[]}
            />
          )}
        </div>
        <div className="mt-6">
          {docsPanelUnreadable ? (
            <LoadNotice text={docsPanelUnreadable} />
          ) : (
            <MemberDocsPanel documents={documents as any[]} />
          )}
        </div>

        {/* Actionable cockpit row — message + document request without leaving the page. */}
        <div className="mt-6">
          <div className="mb-2 text-sm font-semibold text-ink">Quick actions</div>
          <CockpitQuickActions memberId={memberId} />
          <div className="mt-3">
            <SendReminderButton memberId={memberId} />
          </div>
        </div>

        {/* Tasks — the ClickUp replacement: per-member task manager. */}
        <div className="mt-6">
          <div className="mb-2 text-sm font-semibold text-ink">Tasks</div>
          {/* The panel's "No tasks yet." is also its own add-task form. The
              form is withheld with it: a task added over an unreadable list is
              added blind, on top of whatever is already there. */}
          {tasksUnreadable ? (
            <LoadNotice text={tasksUnreadable} />
          ) : (
            <MemberTasksPanel memberId={memberId} tasks={tasks as MemberTask[]} />
          )}
        </div>

        {/* Superadmin-only role management. The gate is fail-closed, which is
            right for an authorization boundary — but a hidden section reads as
            "your account may not change roles", and over an unreadable
            `profiles` row for the VIEWER that is not what happened. The server
            action re-checks the role either way, so nothing here is a
            permission; only the sentence differs. */}
        {viewerRead.readFailed ? (
          <div className="mt-6">
            <div className="mb-2 text-sm font-semibold text-ink">Role management</div>
            <LoadNotice
              text={
                "Your own access level could not be read just now, so role management is not " +
                "offered here. That is not a statement that your account may not change roles. " +
                "Reload in a moment. The detail is in the server log."
              }
            />
          </div>
        ) : canManageRoles ? (
          <div className="mt-6">
            <div className="mb-2 text-sm font-semibold text-ink">Role management</div>
            <div className="max-w-md">
              <RoleManager memberId={memberId} memberName={fullName} currentRole={memberRole} />
            </div>
          </div>
        ) : null}
      </MemberDetailSection>

      {/* 1.6 Client-view mirrors — what the member sees: their guided plan,
          invoices/payments, and message thread, all read-only. */}
      <MemberDetailSection
        title="Member's Next Steps"
        description="The guided plan this member is shown on their dashboard — exactly as the client sees it (read-only)."
      >
        {planUnreadable ? (
          <LoadNotice text={planUnreadable} />
        ) : (
          <MemberPlanPanel steps={planSteps} />
        )}
      </MemberDetailSection>

      {/* 1.7 Unified activity timeline — recent history across all of this
          member's surfaces, newest first. Read-only (staff view, links off). */}
      <MemberDetailSection
        title="Activity timeline"
        description="A unified, newest-first feed of this member's recent activity across applications, certifications, CEUs, documents, payments, invoices, messages, and requests."
      >
        {activityUnreadable && (
          <div className="mb-3">
            <LoadNotice text={activityUnreadable} />
          </div>
        )}
        <ActivityTimeline
          events={activityFeed}
          emptyText={emptyStateText(
            unreadable,
            ACTIVITY_SOURCES,
            "No recorded activity for this member.",
          )}
        />
      </MemberDetailSection>

      {/* 2. Personal Information + Employment */}
      <MemberDetailSection title="Personal Information">
        <FieldGrid
          items={[
            { label: "First name", value: profile.first_name ?? "—" },
            { label: "Middle name", value: profile.middle_name ?? "—" },
            { label: "Last name", value: profile.last_name ?? "—" },
            { label: "Email", value: profile.email ?? "—" },
            { label: "Phone", value: profile.phone ?? "—" },
            { label: "SSN (last 4)", value: profile.ssn_last4 ?? "—" },
            { label: "Date of birth", value: fmt(profile.date_of_birth) },
            { label: "Address", value: profile.address_line1 ?? "—" },
            { label: "City", value: profile.city ?? "—" },
            { label: "State", value: profile.state ?? "—" },
            { label: "ZIP", value: profile.zip_code ?? "—" },
            { label: "Stripe customer", value: profile.stripe_customer_id ?? "—" },
          ]}
        />
        <div className="mt-4">
          <MemberProfileEdit memberId={memberId} profile={profile} />
        </div>
      </MemberDetailSection>

      <MemberDetailSection title="Notification Preferences" description="What this member is opted in to. These gate the automated reminder emails.">
        {/* A null row renders as the schema defaults, which is right for a
            member who has never saved preferences and wrong — twice over — for
            a read that failed: it misreports what they opted out of, and the
            Save button writes those defaults straight over it. */}
        {notifyUnreadable ? (
          <LoadNotice text={notifyUnreadable} />
        ) : (
          <MemberNotifyPrefs memberId={memberId} prefs={notifyPrefs} />
        )}
      </MemberDetailSection>

      <MemberDetailSection title="Employment">
        <DataTable
          head={["Employer", "Position", "Start", "End", "Current"]}
          rows={(employment as any[]).map((e) => [
            e.employer_name ?? "—",
            e.position_title ?? "—",
            fmt(e.start_date),
            e.is_current ? "Present" : fmt(e.end_date),
            e.is_current ? "Yes" : "No",
          ])}
          loadError={unreadableNotice(unreadable, "employment_records")}
          empty="No employment records."
        />
        <div className="mt-4">
          <MemberEmploymentManage memberId={memberId} rows={employment as any[]} />
        </div>
      </MemberDetailSection>

      {/* 3. Certifications + Other Certifications + Issue cert */}
      <MemberDetailSection title="Certifications" id="certifications">
        <DataTable
          head={["Credential", "Number", "Level", "Issued", "Expires", "Sync", "Status"]}
          rows={(certs as any[]).map((c) => [
            c.cert_type ?? "—",
            c.cert_number ?? "—",
            c.ic_rc_level ?? "—",
            fmt(c.issued_date),
            fmt(c.expiration_date),
            c.sync_enabled ? "On" : "Off",
            <StatusBadge key="s" status={c.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "certifications")}
          empty="No certifications issued."
        />
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Issue a certification to this member</div>

          <IssueCertForm members={memberOption} defaultMemberId={memberId} pendingApplications={pendingIssuance} renewalCycle={renewalCycle} />
        </div>
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Manage existing certifications</div>
          {/* Handed [] rows, this panel prints "This member has no
              certifications yet. Issue one from the Issue Certification form."
              and NOTHING else — it is the sentence, not a form — so over an
              unreadable table it is a pure false claim, and one that invites
              staff to issue a duplicate credential. The Issue form above is
              the add path and is unaffected. */}
          {certsUnreadable ? (
            <LoadNotice text={certsUnreadable} />
          ) : (
            <MemberCertManage memberId={memberId} certs={certs as any[]} />
          )}
        </div>
      </MemberDetailSection>

      <MemberDetailSection title="Other Certifications">
        <DataTable
          head={["Credential", "Number", "Issuing board", "Issued", "Expires", "Document"]}
          rows={(otherCerts as any[]).map((c) => [
            c.credential_title ?? "—",
            c.credential_number ?? "—",
            c.issuing_board ?? "—",
            fmt(c.issued_date),
            fmt(c.expiration_date),
            c.doc_path ? <ViewFileButton key="v" bucket="member-documents" path={c.doc_path} /> : "—",
          ])}
          loadError={unreadableNotice(unreadable, "other_certifications")}
          empty="No other certifications recorded."
        />
        <div className="mt-4">
          {/* "No certifications recorded yet. Add one below." — the same claim,
              and this panel's own copy, which the page cannot reword. Its add
              form goes with it for the moment the read is failing; a reload
              brings both back, and nothing is lost from the record. */}
          {otherCertsUnreadable ? (
            <LoadNotice text={otherCertsUnreadable} />
          ) : (
            <MemberOtherCertManage memberId={memberId} rows={otherCerts as any[]} />
          )}
        </div>
      </MemberDetailSection>

      {/* 4. CEU records + compliance KPIs + per-record review */}
      <MemberDetailSection title="Continuing Education (CEUs)">
        <div className="mb-4 rounded-xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between gap-4">
            <span className="font-semibold">Renewal compliance</span>
            {/* A FAILED READ IS NOT AN ABSENT REQUIREMENT, AND IT IS CHECKED
                FIRST. An unreadable `cert_schedules` is exactly what makes
                `compliance.status` "unknown" and `requiredTotal` null, so the
                "not set" branch below would otherwise swallow it — the same
                precedence requirementClaim() gives "unavailable" over
                "unpublished" in lib/ceu-compliance. Amber, because in this
                repo a load fault is amber and an absence is slate or red
                (src/app/(portal)/account/certification-sync/page.tsx). */}
            {schedulesUnavailable ? (
              <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">{REQUIREMENT_UNAVAILABLE_LABEL}</span>
            ) : ceuCardUnreadable ? (
              /* THE OTHER TWO READS THIS CARD IS MADE OF. The branch above is
                 the denominator's; this one is the numerator's and the
                 credential's. Written as a second branch rather than folded
                 into the first because the first is the shape #234 left here
                 and two other suites pin it as the mechanism marker — and
                 because the condition is worth reading on its own line. */
              <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">{REQUIREMENT_UNAVAILABLE_LABEL}</span>
            ) : compliance.status === "unknown" ? (
              <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700" title={`Not set by ABCAC: ${compliance.unknownRequirements.join(", ")}`}>Requirement not set</span>
            ) : compliance.compliant ? (
              <span className="inline-flex items-center rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800">Compliant{compliance.requirementsConfirmed ? "" : " (provisional)"}</span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800">Not yet compliant</span>
            )}
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-4">
            <div>
              <div className="text-sm text-muted">Approved hours</div>
              <div className="mt-1 text-2xl font-bold text-ink">{earnedFigure(compliance.totalApproved)} / {requirementDenominator(compliance.requiredTotal)}</div>
            </div>
            <div>
              <div className="text-sm text-muted">Hours remaining</div>
              <div className="mt-1 text-2xl font-bold text-ink">{ceuHoursUnreadable ? "—" : compliance.remaining ?? "—"}</div>
            </div>
            <div>
              <div className="text-sm text-muted">Ethics</div>
              <div className="mt-1 text-2xl font-bold text-ink">{earnedFigure(compliance.ethics)} / {requirementDenominator(compliance.requiredEthics)}</div>
            </div>
            <div>
              <div className="text-sm text-muted">Cultural Diversity</div>
              <div className="mt-1 text-2xl font-bold text-ink">{earnedFigure(compliance.cultural)} / {requirementDenominator(compliance.requiredCultural)}</div>
            </div>
          </div>
          {compliance.requiredClinicalSupervision !== 0 && (
            <div className="mt-4 border-t border-line pt-4">
              <div className="text-sm text-muted">Clinical Supervision</div>
              <div className="mt-1 text-2xl font-bold text-ink">
                {earnedFigure(compliance.clinicalSupervision)} / {requirementDenominator(compliance.requiredClinicalSupervision)}
              </div>
            </div>
          )}
          {/* Same precedence as the badge. This branch deliberately does NOT
              link /admin/schedules: the figures are probably already entered
              there, and sending staff to retype them over a transient read
              failure is how a correct schedule row gets overwritten. */}
          {schedulesUnavailable ? (
            <p className="mt-3 text-xs text-muted">{REQUIREMENT_UNAVAILABLE_STAFF_NOTE}</p>
          ) : requirementUnreadable ? (
            /* An unreadable `certifications` is the same refusal arrived at
               from the other side: the page does not know WHICH credential's
               figures to look up, and `findScheduleFor(schedules, null)`
               returns undefined, which downstream is indistinguishable from
               ABCAC having published nothing. */
            <p className="mt-3 text-xs text-muted">{REQUIREMENT_UNAVAILABLE_STAFF_NOTE}</p>
          ) : compliance.status === "unknown" ? (
            <p className="mt-3 text-xs text-muted">
              ABCAC has not published the {compliance.unknownRequirements.join(", ")} for this
              credential, so renewal readiness cannot be scored. Set the figures in{" "}
              <a href="/admin/schedules" className="font-semibold text-brand hover:underline">Cert Schedules</a>.
            </p>
          ) : !compliance.requirementsConfirmed ? (
            <p className="mt-3 text-xs text-muted">
              These hours are provisional pending ABCAC confirmation for this credential.
            </p>
          ) : null}
          {/* The NUMERATOR's own refusal, separate from the denominator's: a
              readable 0 hours against a published 40 is a finding staff act
              on, and an unreadable `ceu_records` presented as 0 is a
              fabricated one. Both notes can be true at once. */}
          {ceuHoursUnreadable && (
            <p className="mt-3 text-xs text-muted">{ADMIN_CEU_HOURS_UNREADABLE_NOTE}</p>
          )}
        </div>
        <DataTable
          head={["Course", "Provider", "Hrs", "Category", "Completed", "Certificate", "Status", "Actions"]}
          rows={(ceuRecords as any[]).map((r) => [
            r.course_name ?? "—",
            r.provider ?? "—",
            r.hours ?? "—",
            r.category ?? "—",
            fmt(r.completion_date),
            r.certificate_url ? <ViewFileButton key="v" bucket="ceu-certificates" path={r.certificate_url} /> : "—",
            <StatusBadge key="s" status={r.status} />,
            <ReviewActions key="a" table="ceu_records" id={r.id} status={r.status} memberId={memberId} courseName={r.course_name} hours={r.hours} />,
          ])}
          loadError={unreadableNotice(unreadable, "ceu_records")}
          empty="No CEU records."
        />
      </MemberDetailSection>

      {/* 5. Documents + review + request-document */}
      <MemberDetailSection title="Documents">
        <DataTable
          head={["File", "Type", "Uploaded", "Status", "Review notes", "View", "Actions"]}
          rows={(documents as any[]).map((d) => [
            d.file_name ?? "—",
            d.document_type ?? "—",
            fmt(d.uploaded_at),
            <StatusBadge key="s" status={d.status} />,
            d.admin_notes ?? "—",
            d.file_path ? <ViewFileButton key="v" bucket="member-documents" path={d.file_path} label={d.file_name || "View"} /> : "—",
            <ReviewActions key="a" table="documents" id={d.id} status={d.status} memberId={d.member_id ?? memberId} documentType={d.document_type} fileName={d.file_name} />,
          ])}
          loadError={unreadableNotice(unreadable, "documents")}
          empty="No documents uploaded."
        />
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Open document requests</div>
          <DataTable
            head={["Requested document", "Note", "Requested", "Status"]}
            rows={(docRequests as any[]).map((r) => [
              r.document_type ?? "—",
              r.note ?? "—",
              fmt(r.created_at),
              <StatusBadge key="s" status={r.status} />,
            ])}
            loadError={unreadableNotice(unreadable, "document_requests")}
            empty="No document requests."
          />
        </div>
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Request a document from this member</div>
          <RequestDocumentForm members={memberOption} defaultMemberId={memberId} />
        </div>
      </MemberDetailSection>

      {/* 6. Applications + status control */}
      <MemberDetailSection title="Applications">
        <DataTable
          head={["Type", "Credential", "Submitted", "Reviewed", "Est. completion", "Status", "Actions"]}
          rows={(applications as any[]).map((a) => [
            cap(a.app_type),
            a.cert_type ?? "—",
            fmt(a.submitted_at),
            fmt(a.reviewed_at),
            fmt(a.est_completion),
            <StatusBadge key="s" status={a.status} />,
            <AppStatusControl key="a" id={a.id} status={a.status} memberId={memberId} appType={a.app_type} />,
          ])}
          loadError={unreadableNotice(unreadable, "applications")}
          empty="No applications submitted."
        />
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Set reviewer notes &amp; estimated completion</div>
          <MemberApplicationReview memberId={memberId} applications={applications as any[]} />
        </div>
      </MemberDetailSection>

      {/* 7. Renewals — active certs + days-left, mirroring the member renewals page */}
      <MemberDetailSection title="Renewals" description="Active credentials and renewal urgency (computed from expiration dates).">
        <DataTable
          head={["Credential", "Number", "Expires", "Days left"]}
          rows={(certs as any[])
            .filter((c) => c.status === "active")
            .map((c) => {
              const days = c.expiration_date
                ? Math.ceil((new Date(c.expiration_date).getTime() - Date.now()) / 86_400_000)
                : null;
              const label =
                days === null ? "—" : days < 0 ? "Expired" : `${days}d${days <= 90 ? " (renew soon)" : ""}`;
              return [c.cert_type ?? "—", c.cert_number ?? "—", fmt(c.expiration_date), label];
            })}
          loadError={unreadableNotice(unreadable, "certifications")}
          empty="No active certifications to renew."
        />
      </MemberDetailSection>

      {/* 8. Supervision — both directions (as supervisor / as supervisee, migration 023) */}
      <MemberDetailSection title="Supervision" description="Supervision this member provides (as supervisor) and receives (as supervisee).">
        <div className="mb-2 text-sm font-semibold">As supervisor</div>
        <DataTable
          head={["Supervisee", "Credential", "Linked member", "Start", "End", "Status"]}
          rows={(supervisionAsSupervisor as any[]).map((s) => [
            s.supervisee_name ?? "—",
            s.supervisee_credential ?? "—",
            s.supervisee_member_id ? "Yes" : "—",
            fmt(s.start_date),
            s.end_date ? fmt(s.end_date) : "Present",
            <StatusBadge key="s" status={s.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "supervision_records")}
          empty="No supervision provided."
        />
        <div className="mb-2 mt-6 text-sm font-semibold">As supervisee</div>
        <DataTable
          head={["Supervised by", "Their credential note", "Start", "End", "Status"]}
          rows={(supervisionAsMember as any[]).map((s) => {
            const sup = s.supervisor;
            const supName = sup
              ? ([sup.first_name, sup.last_name].filter(Boolean).join(" ") || sup.email || "—")
              : "—";
            return [
              supName,
              s.supervisee_credential ?? "—",
              fmt(s.start_date),
              s.end_date ? fmt(s.end_date) : "Present",
              <StatusBadge key="s" status={s.status} />,
            ];
          })}
          loadError={unreadableNotice(unreadable, "supervision_records:supervisee")}
          empty="Not recorded as a supervisee."
        />
        <div className="mt-6">
          <div className="mb-2 text-sm font-semibold">Manage supervision (as supervisor) &amp; link supervisees</div>
          <MemberSupervisionManage memberId={memberId} records={supervisionAsSupervisor as any[]} />
        </div>
        <div className="mt-6">
          <div className="mb-2 text-sm font-semibold">Authorizations</div>
          {/* This surface has no table of its own above it, so the manage
              panel's own "none on file" is the only claim made about it. */}
          {authorizationsUnreadable ? (
            <LoadNotice text={authorizationsUnreadable} />
          ) : (
            <MemberAuthorizationManage memberId={memberId} authorizations={supervisionAuthorizations as any[]} />
          )}
        </div>
      </MemberDetailSection>

      {/* 9. Requests: name change, verification, reciprocity */}
      <MemberDetailSection title="Name Change Requests">
        <DataTable
          head={["Current", "New", "Reason", "Submitted", "Doc", "Status", "Actions"]}
          rows={(nameChanges as any[]).map((r) => [
            r.current_name ?? "—",
            r.new_name ?? "—",
            r.reason ?? "—",
            fmt(r.submitted_at),
            r.doc_path ? <ViewFileButton key="v" bucket="name-change-docs" path={r.doc_path} /> : "—",
            <StatusBadge key="s" status={r.status} />,
            <RequestReviewActions key="a" table="name_change_requests" id={r.id} status={r.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "name_change_requests")}
          empty="No name change requests."
        />
      </MemberDetailSection>

      <MemberDetailSection title="Verification Requests" description="One-click Verified / Not Verified decisions email the recipient.">
        <DataTable
          head={["Purpose", "Recipient", "Submitted", "Result", "Status", "Actions"]}
          rows={(verifications as any[]).map((r) => [
            r.purpose ?? "—",
            [r.recipient_name, r.recipient_email].filter(Boolean).join(" · ") || "—",
            fmt(r.submitted_at),
            r.verification_result ? cap(r.verification_result) : "—",
            <StatusBadge key="s" status={r.status} />,
            <RequestReviewActions key="a" table="verification_requests" id={r.id} status={r.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "verification_requests")}
          empty="No verification requests."
        />
      </MemberDetailSection>

      <MemberDetailSection title="Reciprocity Requests">
        <DataTable
          head={["Direction", "Credential", "Destination", "Reason", "Submitted", "Status", "Actions"]}
          rows={(reciprocity as any[]).map((r) => [
            cap(r.direction),
            r.credential ?? "—",
            r.destination ?? "—",
            r.reason ?? "—",
            fmt(r.submitted_at),
            <StatusBadge key="s" status={r.status} />,
            <RequestReviewActions key="a" table="reciprocity_requests" id={r.id} status={r.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "reciprocity_requests")}
          empty="No reciprocity requests."
        />
      </MemberDetailSection>

      {/* 9.5 Client-view mirror — the member's message thread exactly as they
          read it on /account/messages (read-only). */}
      <MemberDetailSection
        title="Messages (member's view)"
        description="The conversation as the member sees it on their Messages page — chronological, read-only."
      >
        {messagesPanelUnreadable ? (
          <LoadNotice text={messagesPanelUnreadable} />
        ) : (
          <MemberMessagesThread messages={messages as any[]} />
        )}
      </MemberDetailSection>

      {/* 9.6 Client-view mirror — the member's invoices & payments exactly as
          they see them on /account/invoices (read-only). */}
      <MemberDetailSection
        title="Invoices (member's view)"
        description="Invoices and payments as the member sees them on their Invoices page — read-only."
      >
        {/* Both reads feed one figure here (the member's paid total), so
            either one failing makes the panel's numbers unsafe to quote back
            to the member. */}
        {invoicesPanelUnreadable ? (
          <LoadNotice text={invoicesPanelUnreadable} />
        ) : (
          <MemberInvoicesPanel invoices={invoices as any[]} payments={payments as any[]} />
        )}
      </MemberDetailSection>

      {/* 10. Messages thread + send box scoped to this member */}
      <MemberDetailSection title="Messages">
        <DataTable
          head={["Date", "From", "Subject", "Message", "Read"]}
          rows={(messages as any[]).map((m) => [
            fmtDT(m.created_at),
            m.from_name ?? "—",
            m.subject ?? "—",
            m.body ?? "—",
            m.is_read ? "Read" : "Unread",
          ])}
          loadError={unreadableNotice(unreadable, "messages")}
          empty="No messages."
        />
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Send a message to this member</div>
          <SendMessageForm members={memberOption} defaultMemberId={memberId} />
        </div>
      </MemberDetailSection>

      {/* 11. Invoices + payments + create invoice scoped to this member */}
      <MemberDetailSection title="Invoices">
        <DataTable
          head={["Invoice #", "Description", "Amount", "Created", "Paid", "Status"]}
          rows={(invoices as any[]).map((inv) => [
            inv.invoice_number ?? "—",
            inv.description ?? "—",
            money(inv.amount_cents),
            fmt(inv.created_at),
            inv.paid_at ? fmt(inv.paid_at) : "—",
            <StatusBadge key="s" status={inv.status} />,
          ])}
          loadError={unreadableNotice(unreadable, "invoices")}
          empty="No invoices."
        />
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Create an invoice for this member</div>
          <CreateInvoiceForm members={memberOption} defaultMemberId={memberId} />
        </div>
        <div className="mt-4">
          <div className="mb-2 text-sm font-semibold">Manage existing invoices</div>
          <MemberInvoiceManage memberId={memberId} invoices={invoices as any[]} />
        </div>
      </MemberDetailSection>

      {/* Every one of this member's payment rows, real and seeded alike, each
          labelled by the one rule in src/lib/admin-payment-provenance.ts. The
          rows come from `select("*")`, so all four id columns the rule reads
          are present — a narrower select would make a genuine charge read as
          unverified here. Nothing is filtered out: staff are the people who
          clear a seeded row, and this is where they find it. */}
      <MemberDetailSection
        title="Payments"
        description={
          paymentsUnreadable
            ? paymentsUnreadable
            : memberPaymentExclusionNote
              ? `${memberPaymentExclusionNote} Rows are listed below with a label; the member's own Invoices page omits the seeded ones entirely, so their total and this one can differ for exactly this reason.`
              : "Every payment row on this member's record. Any row Stripe cannot account for is labelled and left out of the totals above."
        }
      >
        <DataTable
          head={["Product", "Amount", "Provenance", "Mode", "Status", "Date"]}
          rows={(payments as any[]).map((p) => [
            p.product_name ?? p.slug ?? "—",
            money(p.amount_cents),
            adminPaymentFlag(p) ? <PaymentProvenanceBadge key="pv" row={p} /> : "Stripe",
            cap(p.mode),
            <StatusBadge key="s" status={p.status} />,
            fmt(p.created_at),
          ])}
          loadError={unreadableNotice(unreadable, "payments")}
          empty="No payments recorded."
        />
      </MemberDetailSection>
    </>
  );
}
