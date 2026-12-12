import { optionalUserId } from "@/lib/auth/current-user";
import Link from "next/link";
import { SignOutButton } from "@/components/sign-out-button";
import { CtaButton } from "@/components/cta-button";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { WelcomeBanner } from "@/components/dashboard/welcome-banner";
import { KpiCard } from "@/components/dashboard/kpi-card";
import { QuickActions } from "@/components/dashboard/quick-actions";
import { ActivityTimeline as JourneyTimeline } from "@/components/activity-timeline";
import { buildActivityFeed } from "@/lib/activity";
import { NextSteps } from "@/components/dashboard/next-steps";
import { MemberTasksCard, type MemberTask } from "@/components/dashboard/member-tasks-card";
import { MemberAgentPanel } from "@/components/agent/member-agent-panel";
import { TaskRail } from "@/components/agent/task-rail";
import { buildMemberPlan, type AccountStatus } from "@/lib/member-plan";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { computeCompliance, requirementsFromSchedule, CeuLike } from "@/lib/ceu-compliance";
import { type CertSchedule, findScheduleFor, computeDueFromExpiration } from "@/lib/schedules";
import { isAdminRole } from "@/lib/auth/roles";
import { agentWorkspaceEnabled, paymentsEnabled } from "@/lib/feature-flags";
import { buildDecisionActionItems, type DecisionDocument } from "./staff-decisions";
import { examsAwaitingPayment, summarizeUnpaidInvoices, type OpenInvoiceRow } from "./money-owed";
import { insightNextStep, lapsedExpiration, memberStanding, nextRenewalCard } from "./dashboard-standing";
import { nextAction } from "./next-action";
import { certificationHubHref } from "@/components/portal/certification-links";
import { catalogPriceText } from "@/components/portal/fee-labels";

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
  reviewed_at?: string | null;
}
interface Application {
  id: string;
  app_type: string | null;
  cert_type: string | null;
  status: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
}

function completeness(p: Profile | null): number {
  if (!p) return 0;
  const fields = [p.first_name, p.last_name, p.phone, p.address_line1, p.city, p.state, p.zip_code];
  const filled = fields.filter((f) => f && String(f).trim()).length;
  return Math.round((filled / fields.length) * 100);
}

function fmtDate(d: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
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
  let reviewedDocuments: DecisionDocument[] = [];
  let invoiceRows: OpenInvoiceRow[] = [];
  let testingRows: { status: string | null }[] = [];
  let unreadMessages = 0;
  let openDocRequests = 0;
  let backendReady = true;

  if (userId) {
    try {
      const { data: p, error } = await supabase.from("profiles").select("*").eq("id", userId).maybeSingle();
      if (error) throw error;
      profile = p as Profile | null;
      const [
        { data: certs },
        { data: pays },
        { data: ceus },
        { data: apps },
        { count: msgCount },
        { count: docCount },
      ] = await Promise.all([
        supabase.from("certifications").select("*").eq("member_id", userId),
        supabase.from("payments").select("*").eq("member_id", userId).order("created_at", { ascending: false }),
        supabase
          .from("ceu_records")
          .select("id, hours, category, status, course_name, submitted_at, reviewed_at")
          .eq("member_id", userId),
        supabase
          .from("applications")
          .select("id, app_type, cert_type, status, submitted_at, reviewed_at")
          .eq("member_id", userId)
          .order("submitted_at", { ascending: false }),
        supabase.from("messages").select("*", { count: "exact", head: true }).eq("member_id", userId).eq("is_read", false).neq("sender_role", "member"),
        supabase.from("document_requests").select("*", { count: "exact", head: true }).eq("member_id", userId).eq("status", "open"),
      ]);
      certifications = (certs as Certification[]) ?? [];
      payments = (pays as Payment[]) ?? [];
      ceuRecords = (ceus as CeuRecord[]) ?? [];
      applications = (apps as Application[]) ?? [];
      // Reference rules — fetched separately and best-effort so a missing
      // cert_schedules table never breaks the dashboard (falls back to 90d / 40 CEU).
      try {
        const { data: scheds } = await supabase
          .from("cert_schedules")
          .select(
            "credential_type, renewal_cycle_months, ceu_total_required, ceu_ethics_required, ceu_cultural_required, grace_period_days, notes",
          );
        schedules = (scheds as CertSchedule[]) ?? [];
      } catch {
        schedules = [];
      }
      // Admin-assigned tasks surfaced to the member. RLS already restricts this
      // to the member's own rows where visible_to_member = true, so a plain
      // select returns exactly the tasks meant for them. Best-effort: any error
      // leaves an empty list rather than breaking the dashboard. Read-only.
      try {
        const { data: tasks } = await supabase
          .from("member_tasks")
          .select("id, title, detail, status, priority, due_date")
          .eq("member_id", userId)
          .order("due_date", { ascending: true, nullsFirst: false });
        memberTasks = (tasks as MemberTask[]) ?? [];
      } catch {
        memberTasks = [];
      }
      // Documents, for the "ABCAC did not accept this" action item only.
      // Best-effort, like the other secondary reads above.
      try {
        const { data: docs } = await supabase
          .from("documents")
          .select("id, status, document_type, uploaded_at, reviewed_at")
          .eq("member_id", userId);
        reviewedDocuments = (docs as DecisionDocument[]) ?? [];
      } catch {
        reviewedDocuments = [];
      }
      // Money the member still owes: unpaid invoices and exam requests saved
      // but not paid. Best-effort like the reads above; both are the member's
      // own rows under row-level security (read-only for them).
      try {
        const { data: invs } = await supabase
          .from("invoices")
          .select("id, status, amount_cents")
          .eq("member_id", userId);
        invoiceRows = (invs as OpenInvoiceRow[]) ?? [];
      } catch {
        invoiceRows = [];
      }
      try {
        const { data: exams } = await supabase
          .from("testing_requests")
          .select("id, status")
          .eq("member_id", userId);
        testingRows = (exams as { status: string | null }[]) ?? [];
      } catch {
        testingRows = [];
      }
      unreadMessages = msgCount ?? 0;
      openDocRequests = docCount ?? 0;
    } catch {
      backendReady = false;
    }
  }

  const displayName =
    [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Member";
  const syncOn = certifications.some((c) => c.sync_enabled);
  const profilePct = completeness(profile);
  const isAdmin = isAdminRole((profile as { portal_role?: string | null } | null)?.portal_role);

  // Action items
  // CEU compliance is shown against the soonest-expiring active credential's
  // schedule when known; otherwise the 40/3/3 default applies.
  const activeCerts = certifications.filter((c) => c.status === "active");
  const primaryCert = activeCerts
    .slice()
    .sort((a, b) => {
      const aD = a.expiration_date ? new Date(a.expiration_date).getTime() : Infinity;
      const bD = b.expiration_date ? new Date(b.expiration_date).getTime() : Infinity;
      return aD - bD;
    })[0];
  const primarySchedule = findScheduleFor(schedules, primaryCert?.cert_type);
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
  const showCeuActionItem = hasActiveCert && !ceuCompliance.compliant;
  // Things staff decided against that the member can act on (a CEU entry or
  // document that was not accepted, an application that was not approved).
  const decisionItems = buildDecisionActionItems({
    ceus: ceuRecords,
    documents: reviewedDocuments,
    applications,
  });
  // Money owed. Same rule as Invoices & Receipts for what counts as unpaid.
  const unpaidInvoices = summarizeUnpaidInvoices(invoiceRows);
  const examsToPay = examsAwaitingPayment(testingRows);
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

  // The "Next Renewal" card and the insights block follow the member's
  // standing, so a former holder is pointed at renewal (as the banner below
  // does) and only a holder of an active credential is shown CEU-cycle progress.
  const standing = memberStanding(certifications, profile?.cert_status);
  const renewalCard = nextRenewalCard({
    standing,
    primaryDue,
    lapsedOn: lapsedExpiration(certifications),
  });

  // Banner message mirrors the static portal's contextual copy.
  const bannerMessage =
    activeCerts.length === 0
      ? formerHolder
        ? "Welcome back. Your previous ABCAC credential has expired — start a renewal from the Certification tab to reinstate it."
        : "This is your ABCAC account. Applications, exam registration, documents, payments and messages from ABCAC are all here."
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
  // The "application" step is about getting certified, so it follows the
  // latest certification application — not a sync request, an accommodations
  // form or a board packet, which are also rows in `applications`.
  const latestCertApp = applications.find((a) => a.app_type === "initial" || a.app_type === "renewal");
  const planAccountStatus: AccountStatus =
    activeCerts.length > 0
      ? "active"
      : ((latestCertApp?.status as AccountStatus | undefined) ?? "none");
  const planSteps = buildMemberPlan({
    profileCompleteness: profilePct,
    accountStatus: planAccountStatus,
    certifications: planCerts,
    ceuCompliance,
    missingDocuments: openDocRequests,
    formerHolder,
    // The same items the Action Items list below shows, so the two agree.
    attentionItems: decisionItems,
    unpaidInvoices,
    examsAwaitingPayment: examsToPay,
    onlinePaymentsOpen: paymentsEnabled,
  });

  // Same steps, with the two links into the Certification tab opened on the
  // right path (and credential) instead of its "Initial or Recertification?" question.
  const linkedPlanSteps = planSteps.map((step) =>
    step.id === "renew-certification"
      ? { ...step, href: certificationHubHref("renewal", primaryCert?.cert_type) }
      : step.id === "submit-application" && step.href === "/account/certification"
        ? { ...step, href: certificationHubHref(formerHolder ? "renewal" : "initial") }
        : step,
  );

  // Insights block: CEU-cycle progress for a holder of an active credential;
  // for everyone else the one next step this page already knows about.
  const insightStep = insightNextStep({
    standing,
    certApplicationStatus: latestCertApp?.status,
    testingRequests: testingRows,
  });

  // Certification Sync fee per month moved, from the product catalog.
  const syncFee = catalogPriceText("certification-sync");

  // The single most pressing thing, shown first ("Start here"). Same facts as
  // the Next Steps list below; see ./next-action.ts for the order.
  const startHere = nextAction({
    standing,
    openDocumentRequests: openDocRequests,
    sentBack: decisionItems,
    unreadMessages,
    examsAwaitingPayment: examsToPay,
    unpaidInvoices,
    certApplicationStatus: latestCertApp?.status,
    hasExamRequest: testingRows.some((r) => r.status && r.status !== "cancelled"),
    expiring: expiringCerts,
    ceuHoursRemaining: showCeuActionItem ? ceuCompliance.remaining : 0,
    profileCompleteness: profilePct,
    onlinePaymentsOpen: paymentsEnabled,
  });

  // Shortcuts follow the member's standing: a holder renews, a former holder
  // reinstates, and someone not yet certified applies or registers for the exam.
  const quickActions = [
    ...(standing === "active"
      ? [
          { href: "/account/ceus", label: "Log CEU Hours", icon: "📚" },
          { href: "/account/renewals", label: "Renew Certification", icon: "🔄" },
          { href: "/account/certifications", label: "View Certificate", icon: "🏅" },
        ]
      : standing === "lapsed"
        ? [
            { href: certificationHubHref("renewal"), label: "Renew Certification", icon: "🔄" },
            { href: "/account/ceus", label: "Log CEU Hours", icon: "📚" },
            { href: "/account/applications", label: "Application Status", icon: "📋" },
          ]
        : [
            { href: certificationHubHref("initial"), label: "Apply for Certification", icon: "📝" },
            { href: "/account/testing", label: "Exam Registration", icon: "🎓" },
            { href: "/account/applications", label: "Application Status", icon: "📋" },
          ]),
    { href: "/account/documents", label: "Upload Documents", icon: "📄" },
    { href: "/account/requests#reciprocity", label: "IC&RC Transfer", icon: "🌐" },
    {
      href: "/account/messages",
      label: unreadMessages > 0 ? `Messages (${unreadMessages})` : "Messages",
      icon: "✉️",
    },
  ];

  // Compact "Recent activity" feed for the unified journey timeline — built from
  // the records already fetched above, newest-first, capped at 5. Links to the
  // full /account/activity page for everything else.
  const recentJourney = buildActivityFeed(
    {
      applications: applications as unknown as Record<string, unknown>[],
      certifications: certifications as unknown as Record<string, unknown>[],
      payments: payments as unknown as Record<string, unknown>[],
      // reviewed_at is fetched only for the action items above; leave it out
      // here so this compact feed keeps showing exactly what it did before.
      ceuRecords: ceuRecords.map((r) => ({ ...r, reviewed_at: undefined })) as unknown as Record<string, unknown>[],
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

      {!backendReady && (
        <Section compact>
          <div className="rounded-xl border border-accent/40 bg-accent/5 p-6 text-muted">
            We couldn't load your records just now. Please refresh, or open the full portal.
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
        {/* Start here — the single most pressing thing, with a direct button. */}
        {startHere && (
          <div className="mt-6 flex flex-col gap-4 rounded-2xl border-2 border-brand/30 bg-brand/[0.04] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-brand">Start here</div>
              <h3 className="mt-1 text-lg font-semibold text-ink">{startHere.title}</h3>
              <p className="mt-1 text-sm text-muted">{startHere.detail}</p>
            </div>
            <CtaButton href={startHere.href} className="shrink-0">{startHere.cta}</CtaButton>
          </div>
        )}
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
            value={hasActiveCert ? `${ceuCompliance.totalApproved} / ${ceuCompliance.requiredTotal}` : String(ceuCompliance.totalApproved)}
            sub={
              hasActiveCert
                ? `${ceuCompliance.remaining} hour${ceuCompliance.remaining !== 1 ? "s" : ""} remaining`
                : "Approved hours — no renewal target yet"
            }
            progress={hasActiveCert ? ceuCompliance.percent : undefined}
          />
          <KpiCard
            label="Next Renewal"
            value={renewalCard.value}
            sub={renewalCard.sub}
            // A former holder's card opens the Certification tab on Recertification.
            href={renewalCard.href ? certificationHubHref("renewal") : undefined}
          />
          <KpiCard label="Certification Status" value={statusKpi.value} sub={statusKpi.sub} />
        </div>
      </Section>

      {/* Your Next Steps — guided plan toward certification / renewal */}
      <Section title="Your Next Steps" compact>
        <NextSteps steps={linkedPlanSteps} collapseDone onlinePaymentsOpen={paymentsEnabled} />
      </Section>

      {agentWorkspaceEnabled && (
        <Section title="Your Certification Insights" compact>
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <MemberAgentPanel
              ceu={ceuCompliance}
              tasks={openMemberTasks}
              nextStep={
                insightStep && (insightStep.kind === "renew" || insightStep.kind === "apply")
                  ? { ...insightStep, href: certificationHubHref(insightStep.kind === "renew" ? "renewal" : "initial") }
                  : insightStep
              }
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
      {memberTasks.length > 0 && (
        <Section title="Tasks for You" compact>
          <MemberTasksCard tasks={memberTasks} />
        </Section>
      )}

      {/* The former "Action Items" list and "Complete your profile" card repeated
          rows of Your Next Steps word for word (same data, same links); the one
          thing they added — unread messages — is in "Start here", the top bar
          and the Messages shortcut below. */}

      {/* Quick actions */}
      <Section title="Quick Actions" compact>
        <QuickActions actions={quickActions} />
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
          <p className="text-muted">{formerHolder ? "No active credential on file. Start a renewal to reinstate the one that expired." : "No credentials on file yet. Start with the certification path that fits you."}</p>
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
                  <CtaButton href={certificationHubHref("renewal", c.cert_type)} variant="outline" size="sm" className="mt-4">Start Renewal</CtaButton>
                </div>
              );
            })}
          </div>
        )}
        {certifications.length === 0 && (
          <CtaButton href={certificationHubHref(formerHolder ? "renewal" : "initial")} className="mt-6">{formerHolder ? "Renew Your Certification" : "Apply for Certification"}</CtaButton>
        )}
      </Section>

      {/* Certification Sync — a paid request; hidden while payments are paused */}
      {(paymentsEnabled || syncOn) && <Section surface title="Certification Sync" compact>
        <p className="text-muted">
          {syncOn ? "Certification Sync has been applied to your account." : `Align multiple renewal dates into one cycle with a one-time ${syncFee ? `${syncFee} ` : ""}fee per month moved forward.`}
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
          <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="group" aria-label="Table: scroll sideways to see every column">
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
          Receipts and unpaid invoices are under{" "}
          <Link href="/account/invoices" className="font-semibold text-brand">Invoices &amp; Receipts</Link>.
        </p>
      </Section>
    </>
  );
}
