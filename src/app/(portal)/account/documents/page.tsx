import { requireUserId } from "@/lib/auth/current-user";
import { Check, AlertCircle } from "lucide-react";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { OpenRequestsUpload } from "@/components/account/open-requests-upload";
import { SectionCard, EmptyState } from "@/components/account/section-card";
import { DocumentRow } from "@/components/account/documents-list-card";
import { createSupabaseServerClient } from "@/lib/supabase/server";
// The per-credential requirement list lives in lib/document-checklist so this
// page and the dashboard's "Required documents" step cannot disagree.
import { buildDocumentChecklist } from "@/lib/document-checklist";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";

export const metadata = { title: "Documents" };
export const dynamic = "force-dynamic";

interface Doc {
  id: string; document_type: string | null; related_cert: string | null; file_name: string | null; file_path: string | null;
  uploaded_at: string | null; status: string | null; admin_notes: string | null;
}

interface DocumentRequest {
  id: string;
  document_type: string;
  note: string | null;
  created_at: string | null;
}
function badgeClass(s: string | null) {
  if (s === "approved") return "text-success";
  if (s === "rejected") return "text-red-600";
  return "text-amber-600";
}

export default async function DocumentsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const [
    { data, error: docsError },
    { data: latestApp, error: latestAppError },
    { data: openReqData, error: openReqError },
  ] = await Promise.all([
    supabase.from("documents").select("*").eq("member_id", __authUserId).order("uploaded_at", { ascending: false }),
    supabase.from("applications").select("cert_type").eq("member_id", __authUserId).order("submitted_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("document_requests").select("id,document_type,note,created_at").eq("member_id", __authUserId).eq("status", "open").order("created_at", { ascending: false }),
  ]);
  // A failed read must not render as "No documents uploaded yet" — a member who
  // believes their uploads vanished re-uploads everything, or emails staff.
  // All three, not only the documents read: a failed document_requests read
  // hid every outstanding staff request, and a failed applications read scored
  // the checklist against no credential at all.
  const loadError =
    docsError || latestAppError || openReqError
      ? logAndMask(
          "account/documents:load",
          docsError ?? latestAppError ?? openReqError,
          MEMBER_LOAD_ERROR,
        )
      : null;
  const docs = (data as Doc[]) ?? [];
  const openRequests = (openReqData as DocumentRequest[]) ?? [];
  const credential: string | null = (latestApp?.cert_type as string | null) ?? null;
  const checklist = buildDocumentChecklist(docs, credential);

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Documents" intro="Upload supporting documents and track ABCAC's review. Files are stored privately and only visible to you and ABCAC staff." />

      {loadError && (
        <Section compact>
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} The checklist below cannot be scored until your documents load, so treat it as
            incomplete rather than as a list of things still missing.
          </div>
        </Section>
      )}

      {/* Tracking checklist */}
      <Section compact title="Document checklist">
        <SectionCard
          title="Required documents"
          description={
            credential
              ? `Documents typically required for your ${credential} application. Upload anything still marked “Needed.”`
              : "Common documents requested during certification. Upload anything still marked “Needed.”"
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {checklist.map((c) => (
              <div key={c.label} className="flex items-center gap-3 rounded-lg border border-line bg-bg p-4">
                {c.satisfied ? <Check className="h-5 w-5 flex-shrink-0 text-success" aria-hidden /> : <AlertCircle className="h-5 w-5 flex-shrink-0 text-amber-600" aria-hidden />}
                <div className="flex-1">
                  <div className="text-sm font-semibold text-ink">{c.label}</div>
                  <div className={`text-xs capitalize ${c.present ? badgeClass(c.status) : "text-muted"}`}>
                    {c.present ? (c.status === "rejected" ? "Rejected — upload a replacement" : c.status ?? "submitted") : "Needed"}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      </Section>

      <Section compact title="Your documents">
        <SectionCard title="Uploaded documents">
          {loadError ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {loadError}
            </div>
          ) : docs.length === 0 ? (
            <EmptyState>No documents uploaded yet. Use the upload form below to add your first file.</EmptyState>
          ) : (
            <div className="space-y-3">
              {docs.map((d) => (
                <DocumentRow key={d.id} doc={d} />
              ))}
            </div>
          )}
        </SectionCard>
      </Section>

      <OpenRequestsUpload openRequests={openRequests} />
    </>
  );
}
