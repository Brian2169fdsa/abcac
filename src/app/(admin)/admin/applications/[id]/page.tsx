import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, FileCheck2 } from "lucide-react";
import { AdminDigitalApplicationReview } from "@/components/admin/admin-digital-application-review";
import { AppStatusControl } from "@/components/admin/app-status-control";
import { buttonVariants } from "@/components/ui/button";
import type { DigitalApplicationDetails, FormAnnotation } from "@/lib/digital-form-types";
import { getFormDefinition } from "@/lib/form-library";
import { ApplicationThread } from "@/components/application-thread";
import { listThreadMessages, markThreadRead, THREAD_LOAD_ERROR_STAFF } from "@/lib/application-threads-server";
import { FEE_STATUS_META, feeStatusFor, feeStatusForRecords } from "@/lib/payment-linkage";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { postAdminApplicationMessage } from "./actions";

export const dynamic = "force-dynamic";

function parseDetails(notes: string | null): DigitalApplicationDetails | null {
  if (!notes) return null;
  try { const details = JSON.parse(notes) as DigitalApplicationDetails; return details.requestKind === "digital_application_packet" ? details : null; } catch { return null; }
}

export default async function AdminApplicationDetail({ params }: { params: { id: string } }) {
  const admin = createSupabaseAdminClient();
  const { data: application } = await admin.from("applications").select("*, profiles(first_name,last_name,email)").eq("id", params.id).maybeSingle();
  if (!application) notFound();
  const details = parseDetails(application.member_notes);
  if (!details) notFound();
  const { data: signers } = await admin.from("application_signer_requests").select("id,form_key,signer_role,signer_name,signer_email,status,annotations,signature_name,signed_at").eq("application_id", application.id).order("created_at");
  // Fee status for this application — every intake row, not only the settled
  // one, so a refunded fee reads "Refunded" instead of silently reading the
  // same as a fee that was never paid, and an abandoned checkout is visible as
  // in-flight. feeStatusForRecords puts "refunded" ahead of "paid", the same
  // order examPaymentGate uses in src/lib/testing-requests.ts.
  const { data: feeRows } = await admin.from("payment_submissions").select("id,status,product_name,amount_cents,paid_at,stripe_session_id,linked_record_id").eq("linked_record_type", "applications").eq("linked_record_id", application.id).order("created_at", { ascending: false });
  const feeStatus = feeStatusFor(feeStatusForRecords(feeRows ?? []), application.id);
  const feeMeta = FEE_STATUS_META[feeStatus];
  const paidFee = (feeRows ?? []).find((row) => row.status === "paid" || row.status === "refunded") ?? null;
  const stripeSessionId = application.stripe_session_id ?? paidFee?.stripe_session_id ?? (feeRows ?? [])[0]?.stripe_session_id ?? null;
  const forms = details.documents.map((document) => getFormDefinition(document.formKey)).filter((form): form is NonNullable<typeof form> => Boolean(form));
  let paperUrl: string | null = null;
  if (details.paperDocumentPath) {
    const { data } = await admin.storage.from("member-documents").createSignedUrl(details.paperDocumentPath, 60 * 20);
    paperUrl = data?.signedUrl ?? null;
  }
  const name = [application.profiles?.first_name, application.profiles?.last_name].filter(Boolean).join(" ") || application.profiles?.email || "Member";

  // ── THE MESSAGE THREAD (migration 076) ────────────────────────────────────
  // Read with the CALLER'S OWN session, not the service-role client the packet
  // reads above use. Two reasons: 076's SELECT policy (`is_staff()`) is then
  // the gate rather than something the server role steps past, and the same
  // session tells us whether this caller may reply — limited staff may not,
  // because 076 grants INSERT to `is_admin()` only.
  //
  // A failed thread read is NOT an empty thread. It is handed to the panel as
  // a load error so staff are told the conversation could not be fetched,
  // instead of a reassuring "no messages yet" on a record a member is in fact
  // waiting on.
  //
  // The sentence is THREAD_LOAD_ERROR_STAFF, not `thread.error`. The latter is
  // written for the member and ends "nothing you sent has been lost", which
  // says nothing to the administrator — who sent nothing, and is looking at
  // what somebody else asked. The branch is on `thread.unreadable`, the list of
  // tables whose read did not answer: it is always present, so this cannot be
  // the call site that forgets to ask.
  const sb = createSupabaseServerClient();
  const thread = await listThreadMessages(sb, { kind: "application", id: application.id });
  const threadMessages = thread.ok ? thread.messages : [];
  // Opening the record is what "ABCAC has seen it" means, so stamp on view.
  // Only on a successful read: stamping nothing is not the same as stamping an
  // unknown set, and `markThreadRead` issues no UPDATE when there is nothing
  // unread anyway.
  const stamp = thread.ok ? await markThreadRead(sb, "admin", threadMessages) : null;

  return <div className="space-y-6"><Link href="/admin/applications" className="inline-flex items-center gap-2 text-sm font-semibold text-brand"><ArrowLeft className="h-4 w-4" />Back to applications</Link><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-sm font-semibold uppercase tracking-[0.14em] text-brand">{details.workflowTitle}</p><h1 className="mt-1 text-3xl">{name}</h1><p className="mt-2 text-muted">{application.profiles?.email} · {details.submissionMode === "digital" ? "Digital packet" : "Paper upload"}</p><p className="mt-3"><span className={`rounded-full px-3 py-1.5 text-xs font-semibold ${feeMeta.tone}`}>{feeStatus === "unpaid" ? "Application fee not yet paid" : <>{feeMeta.label}{paidFee ? <> · {paidFee.product_name} · ${((paidFee.amount_cents ?? 0) / 100).toFixed(2)}</> : null}</>}</span></p><p className="mt-2 text-xs text-muted">Stripe session: {stripeSessionId || "—"}</p></div><AppStatusControl id={application.id} status={application.status} memberId={application.member_id} appType={application.app_type} note={{ current: application.admin_notes ?? null }} /></div>
    {details.submissionMode === "paper" ? <div className="rounded-2xl border border-line bg-surface p-6"><FileCheck2 className="h-8 w-8 text-brand" /><h2 className="mt-3">Uploaded paper packet</h2><p className="mt-2 text-muted">{details.paperFileName ?? "Completed packet"}</p>{paperUrl && <Link href={paperUrl} target="_blank" className={`${buttonVariants({ variant: "outline" })} mt-5`}><Download className="h-4 w-4" />Open secure file</Link>}</div> : <AdminDigitalApplicationReview forms={forms} documents={details.documents} signerAnnotations={(signers ?? []).map((signer) => ({ formKey: signer.form_key, annotations: (signer.annotations ?? []) as FormAnnotation[] }))} />}
    <div className="rounded-2xl border border-line bg-surface p-6"><h2>Outside signer status</h2><div className="mt-4 grid gap-3 md:grid-cols-2">{signers?.length ? signers.map((signer) => <div key={signer.id} className="rounded-xl border border-line bg-bg p-4"><p className="font-semibold">{signer.signer_name} · {signer.signer_role}</p><p className="mt-1 text-sm text-muted">{signer.signer_email}</p><p className="mt-2 text-sm font-semibold uppercase tracking-wide text-brand">{signer.status}{signer.signature_name ? ` · Signed by ${signer.signature_name}` : ""}</p></div>) : <p className="text-sm text-muted">No outside signers were invited.</p>}</div></div>
    <ApplicationThread
      messages={threadMessages}
      side="admin"
      loadError={thread.unreadable.length > 0 ? THREAD_LOAD_ERROR_STAFF : null}
      readStampError={stamp?.error ?? null}
      /* `.bind` and not a local closure: a plain async function declared in a
         server component is not a server action, and Next refuses to pass one
         to a client component. Binding the id keeps the record this reply is
         filed against on the server, where the client cannot swap it. */
      post={postAdminApplicationMessage.bind(null, application.id)}
    />
  </div>;
}
