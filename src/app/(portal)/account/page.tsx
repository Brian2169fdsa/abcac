import { optionalUserId } from "@/lib/auth/current-user";
import Link from "next/link";
import { SignOutButton } from "@/components/sign-out-button";
import { CtaButton } from "@/components/cta-button";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { WelcomeBanner } from "@/components/dashboard/welcome-banner";
import { KpiCard } from "@/components/dashboard/kpi-card";
import { QuickActions } from "@/components/dashboard/quick-actions";
import { ActivityTimeline, type ActivityEvent } from "@/components/dashboard/activity-timeline";
import { ActivityTimeline as JourneyTimeline } from "@/components/activity-timeline";
import { buildActivityFeed } from "@/lib/activity";
import { NextSteps } from "@/components/dashboard/next-steps";
import { MemberTasksCard, type MemberTask } from "@/components/dashboard/member-tasks-card";
import { MemberAgentPanel } from "@/components/agent/member-agent-panel";
import { TaskRail } from "@/components/agent/task-rail";
import { buildMemberPlan, type AccountStatus } from "@/lib/member-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import {
  computeCompliance,
  governingCredential,
  requirementLabel,
  requirementsFromSchedule,
  standingNote,
  CeuLike,
  REQUIREMENT_UNAVAILABLE_LABEL,
} from "@/lib/ceu-compliance";
import { countOutstandingRequiredDocuments, type ChecklistDocument } from "@/lib/document-checklist";
import { CERT_SCHEDULE_SELECT, type CertSchedule, findScheduleFor, computeDueFromExpiration } from "@/lib/schedules";
import { isAdminRole } from "@/lib/auth/roles";
import { agentWorkspaceEnabled, paymentsEnabled } from "@/lib/feature-flags";
import { formatDate as fmtDate, formatMonthYear } from "@/lib/format";
import { memberVisiblePayments } from "@/lib/member-payment-visibility";

export const metadata = { title: "My Account" };
export const dynamic = "force-dynamic";

interface Certification {
  id: string;
  cert_type: string | null;
  cert_number: string | null;
  status: string | null;
  expiration_date: string | null;
  sync_enabled: boolean | null;
}
interface Payment {
  id: string;
  product_name: string | null;
  amount_cents: number | null;
  status: string | null;
  created_at: string | null;
  // The four id columns `paymentProvenance` reads, so the provenance filter
  // below has something to read. The query is `select("*")`, so they arrive
  // whether or not this interface names them — naming them keeps the
  // dependency visible to the next person who narrows the select.
  stripe_session_id?: string | null;
  stripe_payment_intent?: string | null;
  stripe_charge_id?: string | null;
  stripe_event_id?: string | null;
}
interface Profile {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  cert_status: string | null;
}
interface CeuRecord extends CeuLike {
  id: string;
  course_name?: string | null;
  submitted_at?: string | null;
}
interface Application {
  id: string;
  app_type: string | null;
  cert_type: string | null;
  status: string | null;
  submitted_at: string | null;
}

function completeness(p: Profile | null): number {
  if (!p) return 0;
  const fields = [p.first_name, p.last_name, p.phone, p.address_line1, p.city, p.state, p.zip_code];
  const filled = fields.filter((f) => f && String(f).trim()).length;
  return Math.round((filled / fields.length) * 100);
}

function daysLeft(d: string | null) {
  if (!d) return null;
  return Math.ceil((new Date(d).getTime() - Date.now()) / 86400000);
}
function money(cents: number | null) {
  return "$" + ((cents ?? 0) / 100).toFixed(2);
}
function titleCase(s: string) {
  return s.replace(/\b\w/g, (l) => l.toUpperCase());
}

export default async function AccountPage() {
  const supabase = createSupabaseServerClient();
  const userId = optionalUserId();

  let profile: Profile | null = null;
  let certifications: Certification[] = [];
  let payments: Payment[] = [];
  let ceuRecords: CeuRecord[] = [];
  let applications: Application[] = [];
  let schedules: CertSchedule[] = [];
  let memberTasks: MemberTask[] = [];
  let unreadMessages = 0;
  let openDocRequests = 0;
  // Uploaded documents, for the required-documents checklist (same source the
  // Documents page reads, so the two cannot disagree).
  let uploadedDocuments: ChecklistDocument[] = [];
  let backendReady = true;
  /** The CEU requirement table could not be read — not "ABCAC has not set one". */
  let schedulesUnavailable = false;

  if (userId) {
    try {
      const { data: p, error } = await supabase.from("profiles").select("*").eq("id", userId).maybeSingle();
      if (error) throw error;
      profile = p as Profile | null;
      const [
        { data: certs, error: certsError },
        { data: pays, error: paysError },
        { data: ceus, error: ceusError },
        { data: apps, error: appsError },
        { count: msgCount, error: msgError },
        { count: docCount, error: docCountError },
        { data: docRows, error: docRowsError },
      ] = await Promise.all([
        supabase.from("certifications").select("*").eq("member_id", userId),
        supabase.from("payments").select("*").eq("member_id", userId).order("created_at", { ascending: false }),
        supabase
          .from("ceu_records")
          .select("id, hours, category, status, course_name, submitted_at")
          .eq("member_id", userId),
        supabase
          .from("applications")
          .select("id, app_type, cert_type, status, submitted_at")
          .eq("member_id", userId)
          .order("submitted_at", { ascending: false }),
        supabase.from("messages").select("*", { count: "exact", head: true }).eq("member_id", userId).eq("is_read", false).neq("sender_role", "member"),
        supabase.from("document_requests").select("*", { count: "exact", head: true }).eq("member_id", userId).eq("status", "open"),
        supabase.from("documents").select("document_type,status").eq("member_id", userId),
      ]);
      // supabase-js RESOLVES a failed query — it does not throw — so the
      // `catch` below never saw one of these seven. Every read failure landed
      // as an empty list with `backendReady` still true, and the dashboard then
      // stated, in its own voice, "No active certification", "0 Active
      // Certifications" and "Complete your profile ... to get started with
      // your certification" to a member holding a live credential. That is the
      // confusion PR #199 closed on /account/renewals, on the first page every
      // member sees. Fail the whole panel instead of narrating an empty one.
      const readError =
        certsError ?? paysError ?? ceusError ?? appsError ?? msgError ?? docCountError ?? docRowsError;
      if (readError) throw readError;
      certifications = (certs as Certification[]) ?? [];
      // Filtered ONCE, here, so all three renders below (the "Recent activity"
      // tiles, the unified journey timeline and the Payment History table) show
      // the same set. The table holds seeded fabrications the owner has chosen
      // to keep; without this a member saw them as their own payments.
      payments = memberVisiblePayments((pays as Payment[]) ?? []);
      ceuRecords = (ceus as CeuRecord[]) ?? [];
      applications = (apps as Application[]) ?? [];
      // Reference rules — fetched separately and best-effort so a missing
      // cert_schedules table never breaks the dashboard; a credential with no row
      // reads as "requirement not yet set" rather than the counselor 40/3/3.
      // A failed cert_schedules read is NOT benign: with no row the CEU card
      // says ABCAC "has not published the CEU requirement for your credential
      // yet", which blames ABCAC for a read failure. It is the one read whose
      // absence the page can state honestly, so it stays best-effort — but the
      // real reason is logged and the card is labelled "could not load" rather
      // than "not published".
      // Still wrapped, so a THROWN failure degrades the same way a resolved
      // one now does — this reference table going down must not take the
      // member's own records off the page with it.
      try {
        const { data: scheds, error: schedsError } = await supabase
          .from("cert_schedules")
          .select(CERT_SCHEDULE_SELECT);
        if (schedsError) throw schedsError;
        schedules = (scheds as CertSchedule[]) ?? [];
      } catch (reason) {
        logAndMask("account/dashboard:cert-schedules", reason, MEMBER_LOAD_ERROR);
        schedulesUnavailable = true;
        schedules = [];
      }
      // Admin-assigned tasks surfaced to the member. RLS already restricts this
      // to the member's own rows where visible_to_member = true, so a plain
      // select returns exactly the tasks meant for them. Best-effort: any error
      // leaves an empty list rather than breaking the dashboard. Read-only.
      try {
        const { data: tasks, error: tasksError } = await supabase
          .from("member_tasks")
          .select("id, title, detail, status, priority, due_date")
          .eq("member_id", userId)
          .order("due_date", { ascending: true, nullsFirst: false });
        if (tasksError) throw tasksError;
        memberTasks = (tasks as MemberTask[]) ?? [];
      } catch (reason) {
        // The task rail is additive — an empty one states nothing about the
        // member — so this stays best-effort, with the reason logged.
        logAndMask("account/dashboard:member-tasks", reason, MEMBER_LOAD_ERROR);
        memberTasks = [];
      }
      unreadMessages = msgCount ?? 0;
      openDocRequests = docCount ?? 0;
      uploadedDocuments = (docRows as ChecklistDocument[]) ?? [];
    } catch (reason) {
      // The detail goes to the server log; the member reads the plain banner
      // below. Nothing from Postgres reaches the screen.
      logAndMask("account/dashboard:load", reason, MEMBER_LOAD_ERROR);
      backendReady = false;
    }
  }

  const displayName =
    [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Member";

  // NOTHING ELSE IS RENDERED WHEN THE READ FAILED.
  //
  // A notice over the top of the normal dashboard is not enough here: every
  // tile below is computed from the empty lists, so the page still stated "0
  // Active Certifications", "No active certification" and "Complete your
  // profile ... to get started with your certification" — three confident
  // claims about a member who may hold a live credential, under a one-line
  // apology. One panel, and no numbers at all.
  if (!backendReady) {
    return (
      <>
        <PageHero eyebrow="Member Portal" title={`Welcome, ${displayName}`} />
        <Section compact>
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900">
            <p className="font-semibold">{MEMBER_LOAD_ERROR}</p>
            <p className="mt-2">
              Your credentials, payments, CEU hours and applications are all unchanged — this page
              simply could not read them, so it is showing you no figures rather than zeros.
              Refresh in a moment, and contact ABCAC if it keeps happening.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <CtaButton href="/account" size="sm">Try again</CtaButton>
              <SignOutButton className="self-center text-sm font-semibold text-brand hover:text-brand-600">
                Log out
              </SignOutButton>
            </div>
          </div>
        </Section>
      </>
    );
  }
  const syncOn = certifications.some((c) => c.sync_enabled);
  const profilePct = completeness(profile);
  const isAdmin = isAdminRole((profile as { portal_role?: string | null } | null)?.portal_role);

  // Action items
  const activeCerts = certifications.filter((c) => c.status === "active");
  const primaryCert = activeCerts
    .slice()
    .sort((a, b) => {
      const aD = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
      const bD = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
      return aD - bD;
    })[0];
  // WHICH credential's requirement this member is measured against, and which
  // of the three member states they are in, both come from the one CEU
  // interpreter — so this card, the CEU tracker and the renewals page cannot
  // disagree, and a lapsed holder (most of the 288 invited) is measured against
  // the schedule of the credential they held rather than told ABCAC has not
  // published it.
  const { credential: ceuCredential, standing: ceuStanding } = governingCredential(certifications);
  const primarySchedule = findScheduleFor(schedules, ceuCredential?.cert_type);
  const ceuCompliance = computeCompliance(ceuRecords, requirementsFromSchedule(primarySchedule));
  // "Expiring within 90 days" uses the schedule engine (grace-aware) per cert
  // when a matching schedule exists; otherwise falls back to raw expiration.
  const expiringCerts = activeCerts.filter((c) => {
    if (!c.expiration_date) return false;
    const schedule = findScheduleFor(schedules, c.cert_type);
    if (schedule) {
      const due = computeDueFromExpiration(schedule, c.expiration_date);
      // Surface anything within 90 days OR currently inside its grace window.
      return (due.daysUntilDue <= 90 && due.daysUntilDue > 0) || due.inGracePeriod;
    }
    const t = new Date(c.expiration_date).getTime();
    return t <= Date.now() + 90 * 86400000 && t > Date.now();
  });
  // Only nag about CEUs once the member actually holds an active credential to
  // renew — otherwise a brand-new member with no certs sees "40 hours needed."
  const hasActiveCert = certifications.some((c) => c.status === "active");
  // Only prompt for more hours when there is a published figure to work toward
  // AND something is genuinely short. `compliant` is false whenever ANY
  // requirement is unmet, so a member with all 40 hours but one Ethics hour
  // missing used to be told "0 CEU hours still needed" — a nag that contradicts
  // its own number. Count the category shortfalls separately and name them.
  const ceuHoursShort = ceuCompliance.remaining !== null && ceuCompliance.remaining > 0;
  const ceuCategoriesShort = [
    { label: "Ethics", remaining: ceuCompliance.ethicsRemaining },
    { label: "Cultural Diversity", remaining: ceuCompliance.culturalRemaining },
    { label: "Clinical Supervision", remaining: ceuCompliance.clinicalSupervisionRemaining },
  ].filter((c) => c.remaining !== null && c.remaining > 0);
  const showCeuActionItem =
    hasActiveCert &&
    ceuCompliance.status !== "unknown" &&
    (ceuHoursShort || ceuCategoriesShort.length > 0);
  const hasActionItems =
    unreadMessages > 0 || openDocRequests > 0 || showCeuActionItem || expiringCerts.length > 0;

  // ── Home dashboard (KPI cards + quick actions + activity) ──────────────────
  const firstName = profile?.first_name?.trim() || displayName.split(" ")[0] || "Member";

  // KPI 3: Next renewal — soonest-expiring active credential, schedule-aware.
  const primaryDue =
    primaryCert && primaryCert.expiration_date
      ? (() => {
          const sched = findScheduleFor(schedules, primaryCert.cert_type);
          const nextDue = sched
            ? computeDueFromExpiration(sched, primaryCert.expiration_date).nextDueDate
            : primaryCert.expiration_date;
          return { date: nextDue, days: daysLeft(nextDue) };
        })()
      : null;

  // KPI 4: IC&RC / cert status — derive from active certs or the latest app.
  // A former holder (lapsed legacy credential, no active cert) is shown their
  // real standing instead of being treated like a brand-new applicant.
  const latestApp = applications[0];
  const formerHolder =
    activeCerts.length === 0 &&
    (profile?.cert_status === "former_holder" || certifications.some((c) => c.status === "expired"));
  const statusKpi: { value: string; sub: string } = activeCerts.length > 0
    ? { value: "Active", sub: "Certification in good standing" }
    : formerHolder
      ? { value: "Lapsed", sub: "Certification expired — renewal available" }
      : latestApp
        ? {
            value: titleCase(latestApp.status ?? "submitted"),
            sub: titleCase((latestApp.app_type ?? "Application").replace(/_/g, " ")),
          }
        : { value: "—", sub: "No active certification" };

  // Banner message mirrors the static portal's contextual copy.
  const bannerMessage =
    activeCerts.length === 0
      ? formerHolder
        ? "Welcome back. Your previous ABCAC credential has expired — start a renewal from the Certification tab to reinstate it."
        : "Complete your profile and upload your supporting documents to get started with your certification."
      : schedulesUnavailable
        ? "Your certifications are active. We could not load ABCAC's CEU requirement for your credential just now — keep logging your hours and refresh in a moment."
      : ceuCompliance.remaining === null
        ? "Your certifications are active. ABCAC has not published the CEU requirement for your credential yet — keep logging your hours."
        : ceuCompliance.remaining > 0
        ? `Your certifications are active. ${ceuCompliance.remaining} CEU hour${ceuCompliance.remaining !== 1 ? "s" : ""} remaining to stay compliant.`
        : primaryDue?.days && primaryDue.days > 0
          ? `Your certifications are active and in good standing — ${primaryDue.days} days until your next renewal.`
          : "Your certifications are active and in good standing.";

  // ── "Your Next Steps" guided plan ──────────────────────────────────────────
  // Map already-fetched data into the pure plan builder. For active certs we
  // pass the schedule-aware next-due date (same date the KPI/credential cards
  // show) so the renewal step lines up with the rest of the dashboard.
  const planCerts = certifications.map((c) => {
    const sched = findScheduleFor(schedules, c.cert_type);
    const nextDue =
      sched && c.expiration_date
        ? computeDueFromExpiration(sched, c.expiration_date).nextDueDate
        : c.expiration_date ?? null;
    return { cert_type: c.cert_type, status: c.status, expiration_date: nextDue };
  });
  // The real checklist, by the credential on the member's latest application —
  // the dashboard used to count only staff-raised requests, so it reported
  // "Required documents submitted" while the Documents page listed four
  // outstanding items.
  const outstandingRequiredDocs = countOutstandingRequiredDocuments(
    uploadedDocuments,
    latestApp?.cert_type ?? null,
  );
  const planAccountStatus: AccountStatus =
    activeCerts.length > 0
      ? "active"
      : ((latestApp?.status as AccountStatus | undefined) ?? "none");
  const planSteps = buildMemberPlan({
    profileCompleteness: profilePct,
    accountStatus: planAccountStatus,
    certifications: planCerts,
    ceuCompliance,
    // The CEU step's own sentence, same rule as the "CEUs Completed" tile and
    // the banner above it: a `cert_schedules` read that FAILED is not a
    // requirement ABCAC has not published. Without this the rail still said so,
    // under a banner admitting the page could not read it.
    ceuRequirementReadable: !schedulesUnavailable,
    missingDocuments: openDocRequests,
    outstandingChecklistDocuments: outstandingRequiredDocs,
    formerHolder,
  });

  const quickActions = [
    { href: "/account/ceus", label: "Log CEU Hours", icon: "📚" },
    { href: "/account/certification", label: "Renew Certification", icon: "🔄" },
    { href: "/account/certifications", label: "View Certificate", icon: "🏅" },
    { href: "/account/documents", label: "Upload Documents", icon: "📄" },
    { href: "/account/requests", label: "IC&RC Transfer", icon: "🌐" },
    {
      href: "/account/messages",
      label: unreadMessages > 0 ? `Messages (${unreadMessages})` : "Messages",
      icon: "✉️",
    },
  ];

  // Recent activity — derived from real CEU / application / payment rows.
  const activityEvents: ActivityEvent[] = [
    ...ceuRecords
      .filter((r) => r.submitted_at)
      .map<ActivityEvent>((r) => ({
        date: r.submitted_at ?? null,
        title: `CEU ${r.status === "approved" ? "Approved" : "Submitted"}: ${r.course_name ?? "Course"}${r.hours ? ` (${r.hours} hrs)` : ""}`,
        status: r.status === "approved" ? "done" : "current",
      })),
    ...applications.map<ActivityEvent>((a) => ({
      date: a.submitted_at,
      title: `${a.cert_type ?? titleCase((a.app_type ?? "Certification").replace(/_/g, " "))} Application — ${titleCase((a.status ?? "submitted").replace(/_/g, " "))}`,
      status: a.status === "approved" ? "done" : "current",
    })),
    ...payments.map<ActivityEvent>((p) => ({
      date: p.created_at,
      title: `${p.status === "succeeded" || p.status === "paid" ? "Payment Received" : "Payment"}: ${money(p.amount_cents)}${p.product_name ? ` · ${p.product_name}` : ""}`,
      status: p.status === "succeeded" || p.status === "paid" ? "done" : "default",
    })),
  ]
    .filter((e) => e.date)
    .sort((a, b) => new Date(b.date!).getTime() - new Date(a.date!).getTime())
    .slice(0, 6);

  // Compact "Recent activity" feed for the unified journey timeline — built from
  // the records already fetched above, newest-first, capped at 5. Links to the
  // full /account/activity page for everything else.
  const recentJourney = buildActivityFeed(
    {
      applications: applications as unknown as Record<string, unknown>[],
      certifications: certifications as unknown as Record<string, unknown>[],
      payments: payments as unknown as Record<string, unknown>[],
      ceuRecords: ceuRecords as unknown as Record<string, unknown>[],
    },
    { limit: 5 },
  );

  // Real data for the flag-gated agent panel + task rail: the compliance result
  // computed above plus the member's open admin-assigned tasks (a null status
  // reads as open, matching MemberTasksCard's normalization).
  const openMemberTasks = memberTasks.filter((t) => (t.status ?? "open") === "open");

  return (
    <>
      <PageHero eyebrow="Member Portal" title={`Welcome, ${displayName}`}>
        <div className="flex gap-4">
          <CtaButton href="/account/certifications" size="sm">My Certifications</CtaButton>
          <SignOutButton className="self-center text-sm font-semibold text-brand hover:text-brand-600">Log out</SignOutButton>
        </div>
      </PageHero>

      {schedulesUnavailable && (
        <Section compact>
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900">
            We could not load ABCAC&apos;s CEU requirement for your credential just now, so the CEU
            card below cannot score your hours. Your hours themselves are safe — refresh in a
            moment.
          </div>
        </Section>
      )}

      {isAdmin && (
        <Section compact>
          <Link href="/admin" className="flex items-center justify-between rounded-xl border border-brand bg-brand/5 p-5">
            <div>
              <h3 className="text-base">ABCAC Admin Console</h3>
              <p className="mt-1 text-sm text-muted">Review approvals, documents, CEUs, and applications.</p>
            </div>
            <span className="font-semibold text-brand">Open →</span>
          </Link>
        </Section>
      )}

      {/* Home dashboard: welcome banner + KPI cards */}
      <Section compact>
        <WelcomeBanner firstName={firstName} message={bannerMessage} />
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            label="Active Certifications"
            value={String(activeCerts.length)}
            sub={
              activeCerts.length > 0
                ? activeCerts.map((c) => c.cert_type).filter(Boolean).join(", ") || "Active"
                : "No active certifications"
            }
          />
          <KpiCard
            label="CEUs Completed"
            // "N / not set" is a score against nothing. With the requirement
            // table unreadable there is no denominator to print at all.
            value={
              schedulesUnavailable
                ? "—"
                : `${ceuCompliance.totalApproved} / ${requirementLabel(ceuCompliance.requiredTotal)}`
            }
            sub={
              ceuCompliance.remaining !== null
                ? `${ceuCompliance.remaining} hour${ceuCompliance.remaining !== 1 ? "s" : ""} remaining`
                : // The banner above already says the requirement table could
                  // not be read; this tile must not then blame ABCAC for not
                  // publishing one. Same rule as /account/ceus.
                  schedulesUnavailable
                  ? REQUIREMENT_UNAVAILABLE_LABEL
                  : ceuStanding === "none"
                    ? "No credential yet — nothing to renew"
                    : "Requirement not yet set by ABCAC"
            }
            progress={ceuCompliance.percent ?? undefined}
          />
          <KpiCard
            label="Next Renewal"
            value={primaryDue ? formatMonthYear(primaryDue.date) : "—"}
            sub={
              primaryDue
                ? primaryDue.days !== null && primaryDue.days > 0
                  ? `${primaryDue.days} days remaining`
                  : "Past due"
                : activeCerts.length > 0
                  ? "No expiration set"
                  : formerHolder
                    // A lapsed holder is not a new applicant: the same dashboard
                    // was telling them "Lapsed — renewal available" one card
                    // over and "Apply for certification first" here.
                    ? "Lapsed — start a renewal"
                    : "Apply for certification first"
            }
          />
          <KpiCard label="IC&RC Status" value={statusKpi.value} sub={statusKpi.sub} />
        </div>
      </Section>

      {/* Your Next Steps — guided plan toward certification / renewal */}
      <Section title="Your Next Steps" compact>
        <NextSteps steps={planSteps} />
      </Section>

      {agentWorkspaceEnabled && (
        <Section title="Your Certification Insights" compact>
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <MemberAgentPanel
              ceu={ceuCompliance}
              tasks={openMemberTasks}
              requirementReadable={!schedulesUnavailable}
            />
            <TaskRail
              tasks={openMemberTasks.map((t) => ({
                id: t.id,
                title: t.title?.trim() || "Untitled task",
                detail: t.detail ?? "",
                priority:
                  t.priority === "high" ? "high" : t.priority === "low" ? "low" : "medium",
                status: t.status ?? "open",
                due: t.due_date ? `Due ${fmtDate(t.due_date)}` : undefined,
              }))}
            />
          </div>
        </Section>
      )}

      {/* Tasks assigned to you by ABCAC (read-only) */}
      <Section title="Tasks for You" compact>
        <MemberTasksCard tasks={memberTasks} />
      </Section>

      {/* Action items */}
      {hasActionItems && (
        <Section title="Action Items" compact>
          <div className="flex flex-col gap-3">
            {unreadMessages > 0 && (
              <Link
                href="/account/messages"
                className="flex items-center justify-between rounded-xl border border-amber-400/60 bg-amber-50/60 p-5 transition-colors hover:border-amber-500 dark:bg-amber-900/10"
              >
                <div>
                  <h3 className="text-base font-semibold text-amber-800 dark:text-amber-300">
                    {unreadMessages} unread message{unreadMessages !== 1 ? "s" : ""}
                  </h3>
                  <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-400">
                    You have unread messages from ABCAC.
                  </p>
                </div>
                <span className="font-semibold text-amber-700 dark:text-amber-400">View →</span>
              </Link>
            )}
            {openDocRequests > 0 && (
              <Link
                href="/account/documents"
                className="flex items-center justify-between rounded-xl border border-amber-400/60 bg-amber-50/60 p-5 transition-colors hover:border-amber-500 dark:bg-amber-900/10"
              >
                <div>
                  <h3 className="text-base font-semibold text-amber-800 dark:text-amber-300">
                    ABCAC requested {openDocRequests} document{openDocRequests !== 1 ? "s" : ""}
                  </h3>
                  <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-400">
                    Please upload the requested document{openDocRequests !== 1 ? "s" : ""} to proceed.
                  </p>
                </div>
                <span className="font-semibold text-amber-700 dark:text-amber-400">Upload →</span>
              </Link>
            )}
            {showCeuActionItem && (
              <Link
                href="/account/ceus"
                className="flex items-center justify-between rounded-xl border border-amber-400/60 bg-amber-50/60 p-5 transition-colors hover:border-amber-500 dark:bg-amber-900/10"
              >
                <div>
                  <h3 className="text-base font-semibold text-amber-800 dark:text-amber-300">
                    {ceuHoursShort
                      ? `${ceuCompliance.remaining} CEU hour${ceuCompliance.remaining !== 1 ? "s" : ""} still needed for renewal`
                      : `${ceuCategoriesShort.map((c) => c.label).join(" and ")} hours still needed for renewal`}
                  </h3>
                  <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-400">
                    {ceuHoursShort
                      ? `You need ${ceuCompliance.remaining} more approved CEU hour${ceuCompliance.remaining !== 1 ? "s" : ""} to meet the ${requirementLabel(ceuCompliance.requiredTotal)}-hour requirement.`
                      : `Your total is met, but ${ceuCategoriesShort
                          .map((c) => `${c.remaining} more ${c.label} hour${c.remaining !== 1 ? "s" : ""}`)
                          .join(" and ")} must be approved before you renew.`}
                  </p>
                </div>
                <span className="font-semibold text-amber-700 dark:text-amber-400">Add CEUs →</span>
              </Link>
            )}
            {expiringCerts.length > 0 && (
              <Link
                href="/account/renewals"
                className="flex items-center justify-between rounded-xl border border-amber-400/60 bg-amber-50/60 p-5 transition-colors hover:border-amber-500 dark:bg-amber-900/10"
              >
                <div>
                  <h3 className="text-base font-semibold text-amber-800 dark:text-amber-300">
                    {expiringCerts.length} credential{expiringCerts.length !== 1 ? "s" : ""} expiring within 90 days
                  </h3>
                  <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-400">
                    Renew soon to avoid a lapse in certification status.
                  </p>
                </div>
                <span className="font-semibold text-amber-700 dark:text-amber-400">Renew →</span>
              </Link>
            )}
          </div>
        </Section>
      )}

      {/* Profile completeness */}
      {profilePct < 100 && (
        <Section compact>
          <div className="rounded-xl border border-accent/40 bg-accent/5 p-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="text-base">Complete your profile</h3>
                <p className="mt-1 text-sm text-muted">A complete profile helps ABCAC process your applications faster.</p>
              </div>
              <div className="text-right">
                <div className="font-display text-2xl font-bold text-brand">{profilePct}%</div>
                <Link href="/account/profile" className="text-sm font-semibold text-brand hover:text-brand-600">Finish →</Link>
              </div>
            </div>
            <div
              className="mt-3 h-2 overflow-hidden rounded-full bg-line"
              role="progressbar"
              aria-valuenow={profilePct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Profile completeness"
            >
              <div className="h-full bg-brand" style={{ width: `${profilePct}%` }} />
            </div>
          </div>
        </Section>
      )}

      {/* Quick actions */}
      <Section title="Quick Actions" compact>
        <QuickActions actions={quickActions} />
      </Section>

      {/* Recent activity */}
      <Section title="Recent Activity" compact>
        <ActivityTimeline events={activityEvents} />
      </Section>

      {/* Your activity — compact unified journey timeline */}
      <Section compact>
        <div className="rounded-xl border border-line bg-surface p-6 shadow-sm">
          <div className="mb-4 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-ink">Your activity</h3>
              <p className="mt-0.5 text-sm text-muted">
                Applications, payments, credentials, and more — your full ABCAC history.
              </p>
            </div>
            <Link href="/account/activity" className="shrink-0 text-sm font-semibold text-brand hover:text-brand-600">
              View all →
            </Link>
          </div>
          <JourneyTimeline events={recentJourney} linkable emptyText="No activity yet." />
        </div>
      </Section>

      {/* Credentials */}
      <Section title="Your Credentials" compact>
        {certifications.length === 0 ? (
          <p className="text-muted">No credentials on file yet. Start with the certification path that fits you.</p>
        ) : (
          <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
            {certifications.map((c) => {
              // Next renewal date comes from the cert_schedules engine when this
              // credential has a matching schedule + expiration; else raw expiry.
              const schedule = findScheduleFor(schedules, c.cert_type);
              const due =
                schedule && c.expiration_date
                  ? computeDueFromExpiration(schedule, c.expiration_date)
                  : null;
              const nextDue = due?.nextDueDate ?? c.expiration_date;
              const d = due ? due.daysUntilDue : daysLeft(c.expiration_date);
              const lapsed = due ? due.lapsed : d !== null && d < 0;
              return (
                <div key={c.id} className="rounded-xl border border-line bg-surface p-6">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg">{c.cert_type ?? "Credential"}</h3>
                    <span className="rounded-full border border-line px-2.5 py-0.5 text-xs font-semibold capitalize text-muted">
                      {c.status ?? "unknown"}
                    </span>
                  </div>
                  {c.cert_number && <p className="mt-1 text-sm text-muted">No. {c.cert_number}</p>}
                  <p className="mt-2 text-sm text-muted">
                    Next renewal {fmtDate(nextDue)}
                    {due?.inGracePeriod
                      ? " · in grace period"
                      : lapsed
                        ? " · lapsed"
                        : d !== null && d > 0
                          ? ` · ${d} days left`
                          : ""}
                  </p>
                  <CtaButton href="/account/certification" variant="outline" size="sm" className="mt-4">Start Renewal</CtaButton>
                </div>
              );
            })}
          </div>
        )}
        {certifications.length === 0 && (
          <CtaButton href="/account/apply" className="mt-6">Apply for Certification</CtaButton>
        )}
      </Section>

      {/* Certification Sync — a paid request; hidden while payments are paused */}
      {(paymentsEnabled || syncOn) && <Section surface title="Certification Sync" compact>
        <p className="text-muted">
          {syncOn ? "Certification Sync has been applied to your account." : "Align multiple renewal dates into one cycle with a one-time $15 fee per month moved forward."}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          {syncOn ? (
            <CtaButton href="/account/certification-sync" variant="outline">View Sync Details</CtaButton>
          ) : (
            <CtaButton href="/account/certification-sync" variant="accent">Start Certification Sync</CtaButton>
          )}
        </div>
      </Section>}

      {/* Payment history */}
      <Section title="Payment History" compact>
        {payments.length === 0 ? (
          <p className="text-muted">No payments recorded yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-muted">{fmtDate(p.created_at)}</td>
                    <td className="px-4 py-3">{p.product_name ?? "—"}</td>
                    <td className="px-4 py-3">{money(p.amount_cents)}</td>
                    <td className="px-4 py-3 capitalize text-muted">{p.status ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-sm text-muted">
          Manage your <Link href="/account/applications" className="font-semibold text-brand">applications</Link>,{" "}
          <Link href="/account/ceus" className="font-semibold text-brand">CEUs</Link>, and{" "}
          <Link href="/account/documents" className="font-semibold text-brand">documents</Link> from the tabs above.
        </p>
      </Section>
    </>
  );
}
