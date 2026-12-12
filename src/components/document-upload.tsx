"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { fulfillMatchingDocumentRequests, insertMemberDocument } from "@/lib/document-fulfillment";
import { STANDARD_DOCUMENT_TYPES, standardDocumentTypeFor } from "@/lib/document-checklist";
import { logAndMask } from "@/lib/member-safe-error";
import { Button } from "@/components/ui/button";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const TYPES = STANDARD_DOCUMENT_TYPES;
const CREDENTIALS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS"];
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED = ["pdf", "jpg", "jpeg", "png"];

/**
 * Select values for a staff request carry this prefix, so the option identifies
 * the REQUEST rather than its free-text wording. The upload then stores a
 * standard document_type plus documents.request_id — see document-fulfillment.
 */
const REQUEST_PREFIX = "req:";

export interface OpenRequestOption {
  id: string;
  document_type: string;
}

export function DocumentUpload({
  openRequestTypes = [],
  preselectRequestId,
}: {
  openRequestTypes?: OpenRequestOption[];
  /** document_requests.id the member clicked "Upload this" on. */
  preselectRequestId?: string;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Controlled select: either a standard type, or "req:<request id>".
  const [selection, setSelection] = useState("");

  // "Upload this" on an open request selects that request here.
  useEffect(() => {
    if (preselectRequestId) setSelection(`${REQUEST_PREFIX}${preselectRequestId}`);
  }, [preselectRequestId]);

  /** Resolve the select value into what actually gets stored. */
  function resolveSelection(value: string): { documentType: string; requestId: string | null; requestLabel: string | null } | null {
    if (!value) return null;
    if (value.startsWith(REQUEST_PREFIX)) {
      const requestId = value.slice(REQUEST_PREFIX.length);
      const request = openRequestTypes.find((r) => r.id === requestId);
      if (!request) return null;
      return {
        documentType: standardDocumentTypeFor(request.document_type),
        requestId: request.id,
        requestLabel: request.document_type,
      };
    }
    return { documentType: value, requestId: null, requestLabel: null };
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    const relatedCert = (form.elements.namedItem("related_cert") as HTMLSelectElement).value || null;
    const file = (form.elements.namedItem("file") as HTMLInputElement).files?.[0];
    const chosen = resolveSelection(selection);
    if (!chosen || !file) return setError("Choose a document type and file.");
    if (file.size > MAX_BYTES) return setError("File must be under 10MB.");
    if (!ALLOWED.includes((file.name.split(".").pop() || "").toLowerCase())) return setError("Use a PDF, JPG, or PNG.");

    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); setLoading(false); return; }
      const path = `${user.id}/${Date.now()}_${file.name}`;
      const { error: upErr } = await supabase.storage.from("member-documents").upload(path, file);
      if (upErr) {
        setError(logAndMask("account/documents:upload-file", upErr, "We could not upload that file. Check it is a PDF, JPG, or PNG under 10MB and try again."));
        setLoading(false);
        return;
      }
      const result = await insertMemberDocument(
        supabase,
        {
          member_id: user.id,
          document_type: chosen.documentType,
          related_cert: relatedCert,
          file_name: file.name,
          file_path: path,
          file_size_kb: Math.round(file.size / 1024),
          request_id: chosen.requestId,
        },
        chosen.requestLabel,
      );
      if (!result.ok) {
        // The file is in storage, but without the documents row staff cannot
        // see it — say so plainly rather than reporting a clean "Uploaded".
        setError(logAndMask(
          "account/documents:record-upload",
          result.error,
          "Your file uploaded, but we could not add it to your document list. Please contact ABCAC so staff can confirm they have it.",
        ));
        setLoading(false);
        return;
      }
      // Best-effort: close the request this upload answers. Never block the
      // upload on this — a fulfillment failure leaves the upload intact.
      await fulfillMatchingDocumentRequests(supabase, user.id, {
        requestId: chosen.requestId,
        documentType: chosen.documentType,
      });
      form.reset();
      setSelection("");
      router.refresh();
    } catch (err) {
      setError(logAndMask("account/documents:upload", err, "Upload failed. Please try again, and contact ABCAC if it keeps happening."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="rounded-xl border border-line bg-surface p-6">
      <h3 className="mb-4">Upload a document</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Document type</span>
          <select name="type" className={field} value={selection} onChange={(e) => setSelection(e.target.value)} required>
            <option value="" disabled>— Select —</option>
            {openRequestTypes.length > 0 && (
              <optgroup label="Requested by ABCAC">
                {openRequestTypes.map((r) => (
                  <option key={r.id} value={`${REQUEST_PREFIX}${r.id}`}>{r.document_type}</option>
                ))}
              </optgroup>
            )}
            {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Related certification (optional)</span>
          <select name="related_cert" className={field} defaultValue="">
            <option value="">— None / Not applicable —</option>
            {CREDENTIALS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">File (PDF/JPG/PNG, max 10MB)</span>
          <input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" className="text-sm" required />
        </label>
      </div>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <Button type="submit" disabled={loading} className="mt-4">{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Upload"}</Button>
    </form>
  );
}
