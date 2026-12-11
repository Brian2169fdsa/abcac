import { FileText } from "lucide-react";
import { ViewFileButton } from "@/components/view-file-button";
import { StatusChip } from "@/components/account/status-chip";
import { EditDocumentTypeForm, DeleteDocumentButton } from "@/components/account/document-actions";

interface DocItem {
  id: string;
  document_type: string | null;
  related_cert: string | null;
  file_name: string | null;
  file_path: string | null;
  uploaded_at: string | null;
  status: string | null;
  admin_notes: string | null;
}

/** The application packet a document belongs to (documents/packet-lock.ts). */
interface DocPacket {
  /** The application has been submitted: the packet is locked with it. */
  locked: boolean;
}

function fmt(d: string | null) {
  return d ? new Date(d).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "—";
}

/**
 * Renders a single uploaded document as a brand-matched card row with a status
 * chip, metadata, optional review notes, and a view action. It is a list item:
 * render it inside a <ul> so assistive technology announces the documents as a
 * list ("list, 4 items") rather than a run of unrelated groups.
 *
 * Edit and Delete are offered only where the server actions allow them: the
 * document is still pending AND it is not the packet of an application. A
 * submitted application's packet is locked (no Edit, no Delete); a draft's
 * packet can be renamed but is replaced from the application, not deleted here.
 */
export function DocumentRow({ doc, packet = null }: { doc: DocItem; packet?: DocPacket | null }) {
  const pending = (doc.status ?? "pending") === "pending";
  const canEdit = pending && !packet?.locked;
  const canDelete = pending && !packet;
  return (
    <li className="flex flex-wrap items-start gap-4 rounded-lg border border-line bg-bg p-4">
      <FileText className="mt-0.5 h-5 w-5 flex-shrink-0 text-brand" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-ink">{doc.file_name ?? "Document"}</span>
          <StatusChip status={doc.status ?? "pending"} />
        </div>
        <div className="mt-1 text-sm text-muted">
          {doc.document_type ?? "—"}
          {doc.related_cert ? ` (${doc.related_cert})` : ""} · Uploaded {fmt(doc.uploaded_at)}
        </div>
        {doc.admin_notes && (
          <div className="mt-2 rounded border border-line bg-surface px-3 py-2 text-sm text-muted">
            <span className="font-semibold text-ink">Review notes: </span>
            {doc.admin_notes}
          </div>
        )}
        {pending && packet && (
          <p className="mt-2 text-xs text-muted">
            {packet.locked
              ? "Part of an application packet you submitted. It is locked while ABCAC reviews the application — message ABCAC if it needs to be replaced."
              : "Paper packet for a draft application. To replace it, upload a new packet from the application."}
          </p>
        )}
        {canEdit && <EditDocumentTypeForm id={doc.id} currentType={doc.document_type} />}
      </div>
      <div className="flex flex-shrink-0 flex-col items-end gap-2">
        {doc.file_path && <ViewFileButton bucket="member-documents" path={doc.file_path} />}
        {canDelete && <DeleteDocumentButton id={doc.id} filePath={doc.file_path} />}
      </div>
    </li>
  );
}
