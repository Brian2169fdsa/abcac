import { requireUserId } from "@/lib/auth/current-user";
import { Check, X } from "lucide-react";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { CtaButton } from "@/components/cta-button";
import { ApplicationsStatusChip } from "@/components/account/applications-status-chip";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_READ_ERROR } from "@/lib/member-safe-error";
import { paymentOptionsForApplication } from "@/lib/portal-routing";
import { getWorkflowForApplication } from "@/lib/form-library";
import { paymentsEnabled } from "@/lib/feature-flags";
import { PaymentsPausedNotice } from "@/components/payments-paused-notice";
import { formatDate as fmt } from "@/lib/format";
// The ladder and the index this page has always drawn, now shared with the
// staff console so the member and the administrator read the same stages off
// the same tuple. Nothing about what this page renders changed: `STEPS` is
// `APPLICATION_STAGES` and `stageIndex` is the same switch, default included.
import { APPLICATION_STAGES, stageIndex } from "@/lib/application-stages";

export const metadata = { title: "Application Status" };
export const dynamic = "force-dynamic";

interface Application {
  id: string; app_type: string | null; cert_type: string | null; status: string | null;
  submitted_at: string | null; reviewed_at: string | null; est_completion: string | null; admin_notes: string | null;
}
interface PaymentSubmission { linked_record_id: string | null; status: string | null; }

function title(s: string | null) {
  return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase());
}

const STEPS = APPLICATION_STAGES;

// Exact match only: a payment_submissions row whose linked_record_id is this
// exact application, paid. (Every application-fee checkout requires this link
// server-side — see productRequiresApplication in the checkout route — so
// there is no longer a legacy case to fall back to a same-type/any-payment
// guess for, which could mark the wrong one of two same-type applications paid.)
function feePaid(applicationId: string, submissions: PaymentSubmission[]): boolean {
  return submissions.some((submission) => submission.linked_record_id === applicationId && submission.status === "paid");
}

/** Deep link back into the workspace (or dedicated page) that owns this application. */
function workspaceHref(a: Application): { href: string; label: string } | null {
  if (a.app_type === "cert_sync") return { href: "/account/certification-sync", label: "View sync request" };
  const workflow = getWorkflowForApplication(a.app_type, a.cert_type);
  if (!workflow) return null;
  const href = `/account/forms?workflow=${encodeURIComponent(workflow.key)}&application=${encodeURIComponent(a.id)}`;
  return a.status === "draft" ? { href, label: "Continue application" } : { href, label: "View packet" };
}

/**
 * `hasReviewerNote` exists because this banner used to send the member to read
 * something that is often not there.
 *
 * The reviewer note IS `applications.admin_notes`, rendered further down this
 * card under "Note from ABCAC" — and that column is null unless a staff member
 * has typed into the review panel. "see reviewer notes below" on a card with no
 * note below it is a dead end on the worst screen in the portal, so the
 * sentence now depends on whether there is a note to read.
 */
function Timeline({ status, hasReviewerNote = false }: { status: string | null; hasReviewerNote?: boolean }) {
  if (status === "draft") {
    return (
      <div className="rounded-lg border border-dashed border-line bg-bg px-4 py-3 text-sm text-muted">
        Draft — not yet submitted to ABCAC. Continue the application to finish and submit it.
      </div>
    );
  }
  const rejected = status === "rejected";
  const idx = stageIndex(status);
  if (rejected) {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-600">
        <X className="h-4 w-4" aria-hidden /> {hasReviewerNote
          ? "Not approved — read the note from ABCAC below."
          : "Not approved — no reason has been added here. Use Messages to ask ABCAC why."}
      </div>
    );
  }
  return (
    <ol className="flex items-center">
      {STEPS.map((label, i) => {
        const done = i < idx;
        const current = i === idx && status !== "approved";
        const complete = i <= idx && status === "approved";
        const active = done || complete;
        return (
          <li key={label} className="flex flex-1 items-center last:flex-none">
            <div className="flex flex-col items-center">
              <span className={`flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-bold ${
                active ? "border-brand bg-brand text-white" : current ? "border-brand text-brand" : "border-line text-muted"
              }`}>
                {active ? <Check className="h-4 w-4" aria-hidden /> : i + 1}
              </span>
              <span className={`mt-1 whitespace-nowrap text-xs font-semibold ${active || current ? "text-ink" : "text-muted"}`}>{label}</span>
            </div>
            {i < STEPS.length - 1 && <span className={`mx-2 h-0.5 flex-1 ${i < idx ? "bg-brand" : "bg-line"}`} />}
          </li>
        );
      })}
    </ol>
  );
}

export default async function ApplicationsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const uid = __authUserId;

  const [
    { data: apps, error: appsError },
    { data: paymentSubmissions, error: submissionsError },
    { count: docCount, error: docCountError },
  ] = await Promise.all([
    supabase.from("applications").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("payment_submissions").select("linked_record_id,status").eq("member_id", uid).eq("linked_record_type", "applications"),
    supabase.from("documents").select("*", { count: "exact", head: true }).eq("member_id", uid),
  ]);
  // Three distinct lies a dropped error told here:
  //   * a failed applications read rendered "You haven't submitted an
  //     application yet" to someone whose packet is in ABCAC's review queue;
  //   * a failed payment_submissions read marked every fee "Not recorded" and
  //     offered the pay buttons again, so a member could pay twice;
  //   * a failed documents count read as "0 documents on file".
  // One plain sentence instead, and the fee state says "could not check".
  const loadError =
    appsError || submissionsError || docCountError
      ? logAndMask(
          "account/applications:load",
          appsError ?? submissionsError ?? docCountError,
          MEMBER_READ_ERROR,
        )
      : null;
  const applications = (apps as Application[]) ?? [];
  const submissions = (paymentSubmissions as PaymentSubmission[]) ?? [];
  /** True when we could not read the payment records at all. */
  const feeStateUnknown = Boolean(submissionsError);

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Application Status" intro="Track where each of your certification and recertification applications stands." />
      <Section compact>
        {loadError && (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} Do not start a new application or pay a fee again on the strength of what
            this page shows while that is true.
          </div>
        )}
        {applications.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            {loadError ? (
              <p className="text-muted">
                Your applications could not be loaded just now, so none are listed here. This is
                not a statement that you have never applied.
              </p>
            ) : (
              <>
                <p className="text-muted">You haven&apos;t submitted an application yet.</p>
                <div className="mt-4 flex justify-center gap-3">
                  <CtaButton href="/account/apply">Apply for Certification</CtaButton>
                  <CtaButton href="/account/certification" variant="outline">Submit Recertification</CtaButton>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {applications.map((a) => (
              <div key={a.id} className="rounded-xl border border-line bg-surface p-6">
                <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-lg font-bold text-ink">{title(a.app_type)}{a.cert_type ? ` — ${a.cert_type}` : ""}</h3>
                    <p className="text-sm text-muted">{a.status === "draft" || !a.submitted_at ? "Saved draft" : `Submitted ${fmt(a.submitted_at)}`}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => { const link = workspaceHref(a); return link ? <CtaButton href={link.href} size="sm" variant={a.status === "draft" ? "primary" : "outline"}>{link.label}</CtaButton> : null; })()}
                    {/* The thread for this one application. Tied to the record
                        rather than the member's general mailbox, so a question
                        about a packet reaches the administrator with the packet
                        in front of them (migration 076). */}
                    <CtaButton href={`/account/applications/${a.id}`} size="sm" variant="outline">Messages</CtaButton>
                    <ApplicationsStatusChip status={a.status} />
                  </div>
                </div>

                <Timeline status={a.status} hasReviewerNote={Boolean((a.admin_notes ?? "").trim())} />

                <div className="mt-6 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-line bg-bg p-3 text-sm">
                    <div className="text-muted">Fee</div>
                    <div
                      className={`font-semibold ${
                        !feeStateUnknown && feePaid(a.id, submissions)
                          ? "text-success"
                          : "text-amber-600"
                      }`}
                    >
                      {feeStateUnknown
                        ? "Could not check"
                        : feePaid(a.id, submissions)
                          ? "Paid"
                          : "Not recorded"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-bg p-3 text-sm">
                    <div className="text-muted">Documents on file</div>
                    <div className="font-semibold text-ink">{docCountError ? "—" : docCount ?? 0}</div>
                  </div>
                  <div className="rounded-lg border border-line bg-bg p-3 text-sm">
                    <div className="text-muted">Est. completion</div>
                    <div className="font-semibold text-ink">{a.est_completion ? fmt(a.est_completion) : "—"}</div>
                  </div>
                </div>

                {/* Trimmed, so a note of whitespace cannot print an empty
                    "Note from ABCAC" box that the banner above sends the member
                    to read. The same test decides the banner's wording. */}
                {(a.admin_notes ?? "").trim() && (
                  <div className="mt-4 rounded-lg border border-line bg-bg p-4 text-sm">
                    <div className="font-semibold text-ink">Note from ABCAC</div>
                    <p className="mt-1 text-muted">{a.admin_notes}</p>
                  </div>
                )}

                {(a.status === null || a.status === "submitted") && !feeStateUnknown && !feePaid(a.id, submissions) && !paymentsEnabled && paymentOptionsForApplication(a.app_type ?? "", a.id).length > 0 && (
                  <div className="mt-4"><PaymentsPausedNotice compact /></div>
                )}
                {(a.status === null || a.status === "submitted") && !feeStateUnknown && !feePaid(a.id, submissions) && paymentsEnabled && (
                  <div className="mt-4 rounded-xl border border-brand/15 bg-brand/[0.04] p-4">
                    <p className="text-sm font-semibold text-ink">Complete the payment linked to this application</p>
                    <p className="mt-1 text-sm text-muted">Choose the correct option below. The payment will be recorded against this exact application.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {paymentOptionsForApplication(a.app_type ?? "", a.id).map((option) => (
                        <CtaButton key={option.href} href={option.href} size="sm">{option.label}</CtaButton>
                      ))}
                      <CtaButton href="/account/documents" variant="outline" size="sm">Review documents</CtaButton>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
