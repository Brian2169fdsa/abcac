import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, FileCheck2 } from "lucide-react";
import { AdminDigitalApplicationReview } from "@/components/admin/admin-digital-application-review";
import { MemberApplicationReview } from "@/components/admin/member-application-review";
import { RecordOfflinePayment } from "@/components/admin/record-offline-payment";
import { buttonVariants } from "@/components/ui/button";
import type { DigitalApplicationDetails, FormAnnotation } from "@/lib/digital-form-types";
import { getFormDefinition } from "@/lib/form-library";
import { applicationHasFee } from "@/lib/offline-payments";
import { requireStaff } from "@/lib/auth/current-user";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { formatBusinessDate } from "@/lib/admin-reports";
import { ApplicationDecisionForm } from "./decision-form";
import { nextStepFor } from "../helpers";

export const dynamic = "force-dynamic";

function parseDetails(notes: string | null): DigitalApplicationDetails | null {
  if (!notes) return null;
  try { const details = JSON.parse(notes) as DigitalApplicationDetails; return details.requestKind === "digital_application_packet" ? details : null; } catch { return null; }
}

function title(s: string | null | undefined) { return (s ?? "").replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()); }
/** Dates are shown in Arizona time. */
const fmt = formatBusinessDate;

/**
 * What staff do after approving: issue the credential (initial certification)
 * or approve the renewal so the expiration date moves (renewal).
 */
function NextStep({ application, certificateIssued }: { application: any; certificateIssued: boolean }) {
  const step = nextStepFor(application, certificateIssued);
  if (!step) return null;
  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
      <h2 className="text-base font-semibold text-amber-900">{step.title}</h2>
      <p className="mt-1 text-sm text-amber-900">{step.body}</p>
      <Link href={step.href} className={`${buttonVariants({ variant: "outline" })} mt-3`}>{step.linkLabel} →</Link>
    </div>
  );
}

async function certificateIssuedFor(admin: ReturnType<typeof createSupabaseAdminClient>, applicationId: string): Promise<boolean> {
  const { data } = await admin.from("certifications").select("id").eq("source_application_id", applicationId).limit(1);
  return Array.isArray(data) && data.length > 0;
}

/**
 * What the member wrote, for an application that is not a digital packet.
 * member_notes is either free text or a JSON object written by one of the
 * request forms; for JSON only the simple values are listed, in plain words.
 */
function memberNoteLines(notes: string | null): string[] {
  const text = (notes ?? "").trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [text];
    return Object.entries(parsed as Record<string, unknown>)
      .filter(([, value]) => (typeof value === "string" && value.trim() !== "") || typeof value === "number" || typeof value === "boolean")
      .map(([key, value]) => `${title(key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase())}: ${typeof value === "boolean" ? (value ? "Yes" : "No") : String(value)}`);
  } catch { return [text]; }
}

export default async function AdminApplicationDetail({ params }: { params: { id: string } }) {
  // Staff only. This page reads with the service-role client (which bypasses
  // row-level security), so it checks the caller's role itself — same check as
  // the admin layout (requireStaff) — and does not rely on the middleware or layout alone.
  await requireStaff();

  const admin = createSupabaseAdminClient();
  const { data: application } = await admin.from("applications").select("*, profiles(first_name,last_name,email)").eq("id", params.id).maybeSingle();
  if (!application) notFound();
  const details = parseDetails(application.member_notes);
  if (!details) return <ReducedApplicationDetail application={application} />;
  const { data: signers } = await admin.from("application_signer_requests").select("id,form_key,signer_role,signer_name,signer_email,status,annotations,signature_name,signed_at").eq("application_id", application.id).order("created_at");
  const { data: paidFee } = await admin.from("payment_submissions").select("id,product_name,amount_cents,paid_at").eq("linked_record_type", "applications").eq("linked_record_id", application.id).eq("status", "paid").limit(1).maybeSingle();
  const forms = details.documents.map((document) => getFormDefinition(document.formKey)).filter((form): form is NonNullable<typeof form> => Boolean(form));
  let paperUrl: string | null = null;
  if (details.paperDocumentPath) {
    const { data } = await admin.storage.from("member-documents").createSignedUrl(details.paperDocumentPath, 60 * 20);
    paperUrl = data?.signedUrl ?? null;
  }
  const name = [application.profiles?.first_name, application.profiles?.last_name].filter(Boolean).join(" ") || application.profiles?.email || "Member";
  const hasFee = applicationHasFee(application.app_type);
  const openForPayment = ["submitted", "under_review"].includes(application.status ?? "");
  const certificateIssued = await certificateIssuedFor(admin, application.id);

  return <div className="space-y-6"><Link href="/admin/applications" className="inline-flex items-center gap-2 text-sm font-semibold text-brand"><ArrowLeft className="h-4 w-4" />Back to applications</Link><div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0 max-w-full [overflow-wrap:anywhere]"><p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand">{details.workflowTitle}</p><h1 className="mt-1 text-3xl">{application.member_id ? <Link href={`/admin/members/${application.member_id}`} className="hover:underline">{name}</Link> : name}</h1><p className="mt-2 text-muted">{application.profiles?.email} · {details.submissionMode === "digital" ? "Digital packet" : "Paper upload"} · Submitted {fmt(application.submitted_at)}</p><p className="mt-3">{paidFee ? <span className="rounded-full bg-success/10 px-3 py-1.5 text-xs font-semibold text-success">Fee paid · {paidFee.product_name} · ${((paidFee.amount_cents ?? 0) / 100).toFixed(2)}{paidFee.paid_at ? ` · ${fmt(paidFee.paid_at)}` : ""}</span> : hasFee ? <span className="rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800">Application fee not yet paid</span> : <span className="rounded-full bg-line px-3 py-1.5 text-xs font-semibold text-muted">No application fee for this type</span>}</p>{!paidFee && hasFee && openForPayment && application.member_id && <div className="mt-3"><RecordOfflinePayment compact targetType="application" targetId={application.id} memberId={application.member_id} /></div>}{!paidFee && hasFee && !openForPayment && <p className="mt-3 text-sm text-muted">A fee can be recorded only while the application is submitted or under review.</p>}{application.member_id && <p className="mt-3 text-sm"><Link href={`/admin/members/${application.member_id}`} className="font-semibold text-brand hover:underline">Member record and uploaded documents →</Link></p>}</div><ApplicationDecisionForm id={application.id} status={application.status} note={application.admin_notes ?? null} feeUnpaid={hasFee && !paidFee} /></div>
    <NextStep application={application} certificateIssued={certificateIssued} />
    {details.submissionMode === "paper" ? <div className="rounded-2xl border border-line bg-surface p-6"><FileCheck2 className="h-8 w-8 text-brand" /><h2 className="mt-3">Uploaded paper packet</h2><p className="mt-2 text-muted">{details.paperFileName ?? "Completed packet"}</p>{paperUrl && <Link href={paperUrl} target="_blank" className={`${buttonVariants({ variant: "outline" })} mt-5`}><Download className="h-4 w-4" />Open secure file</Link>}</div> : <AdminDigitalApplicationReview forms={forms} documents={details.documents} signerAnnotations={(signers ?? []).map((signer) => ({ formKey: signer.form_key, annotations: (signer.annotations ?? []) as FormAnnotation[] }))} />}
    <div className="rounded-2xl border border-line bg-surface p-6"><h2>Outside signer status</h2><div className="mt-4 grid gap-3 md:grid-cols-2">{signers?.length ? signers.map((signer) => <div key={signer.id} className="rounded-xl border border-line bg-bg p-4"><p className="font-semibold">{signer.signer_name} · {signer.signer_role}</p><p className="mt-1 text-sm text-muted">{signer.signer_email}</p><p className="mt-2 text-sm font-semibold uppercase tracking-wide text-brand">{title(signer.status)}{signer.signature_name ? ` · Signed by ${signer.signature_name}` : ""}</p></div>) : <p className="text-sm text-muted">No outside signers were invited.</p>}</div></div>
  </div>;
}

/**
 * An application with no digital-packet details (filed before the digital
 * packets, entered by staff, or a request type that has no packet). There are
 * no forms to review, but staff still need to open it: see who filed it, set
 * its status, keep review notes and record a fee paid by check or cash.
 */
async function ReducedApplicationDetail({ application }: { application: any }) {
  const admin = createSupabaseAdminClient();
  const { data: paidFee } = await admin.from("payment_submissions").select("id,product_name,amount_cents,paid_at").eq("linked_record_type", "applications").eq("linked_record_id", application.id).eq("status", "paid").limit(1).maybeSingle();
  const name = [application.profiles?.first_name, application.profiles?.last_name].filter(Boolean).join(" ") || application.profiles?.email || "Member";
  const hasFee = applicationHasFee(application.app_type);
  const openForPayment = ["submitted", "under_review"].includes(application.status ?? "");
  const noteLines = memberNoteLines(application.member_notes);
  const certificateIssued = await certificateIssuedFor(admin, application.id);

  return <div className="space-y-6"><Link href="/admin/applications" className="inline-flex items-center gap-2 text-sm font-semibold text-brand"><ArrowLeft className="h-4 w-4" />Back to applications</Link>
    <div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0 max-w-full [overflow-wrap:anywhere]"><p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand">{title(application.app_type) || "Application"}{application.cert_type ? ` · ${application.cert_type}` : ""}</p><h1 className="mt-1 text-3xl">{application.member_id ? <Link href={`/admin/members/${application.member_id}`} className="hover:underline">{name}</Link> : name}</h1><p className="mt-2 text-muted">{application.profiles?.email ?? "No email on file"} · Submitted {fmt(application.submitted_at)} · Status: {title(application.status) || "—"}</p>
      <p className="mt-3">{paidFee ? <span className="rounded-full bg-success/10 px-3 py-1.5 text-xs font-semibold text-success">Fee paid · {paidFee.product_name} · ${((paidFee.amount_cents ?? 0) / 100).toFixed(2)}{paidFee.paid_at ? ` · ${fmt(paidFee.paid_at)}` : ""}</span> : hasFee ? <span className="rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800">Application fee not yet paid</span> : <span className="rounded-full bg-line px-3 py-1.5 text-xs font-semibold text-muted">No application fee for this type</span>}</p>
      {!paidFee && hasFee && openForPayment && application.member_id && <div className="mt-3"><RecordOfflinePayment compact targetType="application" targetId={application.id} memberId={application.member_id} /></div>}
      {!paidFee && hasFee && !openForPayment && <p className="mt-3 text-sm text-muted">A fee can be recorded only while the application is submitted or under review.</p>}
      {application.member_id && <p className="mt-3 text-sm"><Link href={`/admin/members/${application.member_id}`} className="font-semibold text-brand hover:underline">Member record and uploaded documents →</Link></p>}
    </div><ApplicationDecisionForm id={application.id} status={application.status} note={application.admin_notes ?? null} feeUnpaid={hasFee && !paidFee} /></div>
    <NextStep application={application} certificateIssued={certificateIssued} />
    <div className="rounded-2xl border border-line bg-surface p-6"><h2>Application details</h2><p className="mt-2 text-sm text-muted">This application has no digital packet, so there are no forms to review on this page.</p>
      <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
        <div><dt className="font-semibold">Type</dt><dd className="text-muted">{title(application.app_type) || "—"}</dd></div>
        <div><dt className="font-semibold">Credential</dt><dd className="text-muted">{application.cert_type ?? "—"}</dd></div>
        <div><dt className="font-semibold">Signed by</dt><dd className="text-muted">{application.signature_name ?? "—"}</dd></div>
        <div><dt className="font-semibold">Last reviewed</dt><dd className="text-muted">{fmt(application.reviewed_at)}</dd></div>
      </dl>
      <h3 className="mt-5 text-sm font-semibold">Notes from the member</h3>
      {noteLines.length ? <ul className="mt-2 space-y-1 text-sm text-muted">{noteLines.map((line, index) => <li key={index} className="whitespace-pre-wrap break-words">{line}</li>)}</ul> : <p className="mt-2 text-sm text-muted">The member left no notes.</p>}
    </div>
    {application.member_id && <div><p className="mb-2 text-sm text-muted">Estimated completion date and review notes. The notes saved here are the same note the member sees with the decision.</p><MemberApplicationReview memberId={application.member_id} applications={[application]} /></div>}
  </div>;
}
