"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { fulfillMatchingDocumentRequests } from "@/lib/document-fulfillment";
import { Button } from "@/components/ui/button";
import { UPLOAD_ACCEPT, buildMemberUploadPath, errorMessage, recordNotSavedMessage, validateUploadFile } from "@/lib/upload-files";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const TYPES = [
  "Education Verification (Degree/Transcript)",
  "Experience Documentation (Hours Log)",
  "Training Verification (Certificate)",
  "Supervision Agreement",
  "CEU Certificate of Completion",
  "ID / Government Photo ID",
  "IC&RC Reciprocity Documents",
  "Other",
];
const CREDENTIALS = ["CAC", "CADAC", "AADC", "CCS", "CCJP", "CPRS", "CPS"];

export interface OpenRequestOption {
  id: string;
  document_type: string;
}

export function DocumentUpload({ openRequestTypes = [], preselectType }: { openRequestTypes?: OpenRequestOption[]; preselectType?: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  // Controlled type select so a requested document can pre-select it.
  const [type, setType] = useState("");

  // When the member clicks "Upload this" on an open request, pre-select its type.
  useEffect(() => {
    if (preselectType) setType(preselectType);
  }, [preselectType]);

  // Requested document_types that aren't already one of the standard options —
  // surfaced as extra select entries so a member can fulfill them exactly.
  const requestedExtras = openRequestTypes
    .map((r) => r.document_type)
    .filter((t, i, arr) => t && !TYPES.includes(t) && arr.indexOf(t) === i);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const form = e.currentTarget;
    const relatedCert = (form.elements.namedItem("related_cert") as HTMLSelectElement).value || null;
    const file = (form.elements.namedItem("file") as HTMLInputElement).files?.[0];
    if (!type || !file) return setError("Choose a document type and file.");
    const invalid = validateUploadFile(file);
    if (invalid) return setError(invalid);

    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError("Session expired — sign in again."); setLoading(false); return; }
      // Stored under <member id>/<timestamp>_<sanitized name>; the original
      // name is kept only as the display name on the record below.
      const path = buildMemberUploadPath(user.id, file.name);
      const { error: upErr } = await supabase.storage.from("member-documents").upload(path, file);
      if (upErr) throw new Error(`Upload failed: ${errorMessage(upErr, "please try again")}`);
      const { error: insErr } = await supabase.from("documents").insert({
        member_id: user.id, document_type: type, related_cert: relatedCert, file_name: file.name, file_path: path,
        file_size_kb: Math.round(file.size / 1024), status: "pending",
      });
      if (insErr) {
        // The file is in storage but has no record: remove it (best effort) so a
        // retry does not leave an orphan, and tell the member what happened.
        try { await supabase.storage.from("member-documents").remove([path]); } catch { /* ignore */ }
        throw new Error(recordNotSavedMessage(insErr));
      }
      // Best-effort: close any matching open document request. Never block the
      // upload on this — a fulfillment failure leaves the upload intact.
      try { await fulfillMatchingDocumentRequests(supabase, user.id, type); } catch { /* the upload itself succeeded */ }
      form.reset();
      setType("");
      setSuccess(`"${file.name}" was uploaded and sent to ABCAC for review. It now appears in your documents list.`);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "Upload failed. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="rounded-xl border border-line bg-surface p-6">
      <h3 className="mb-4">Upload a document</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Document type</span>
          <select name="type" className={field} value={type} onChange={(e) => setType(e.target.value)} required>
            <option value="" disabled>— Select —</option>
            {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            {requestedExtras.length > 0 && (
              <optgroup label="Requested by ABCAC">
                {requestedExtras.map((t) => <option key={t} value={t}>{t}</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Related certification (optional)</span>
          <select name="related_cert" className={field} defaultValue="">
            <option value="">— None / Not applicable —</option>
            {CREDENTIALS.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">File (PDF/JPG/PNG, max 10MB)</span>
          <input name="file" type="file" accept={UPLOAD_ACCEPT} className="text-sm" required />
        </label>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {success && <p role="status" className="mt-3 rounded-lg border border-success/40 bg-success/5 px-3 py-2 text-sm text-success">{success}</p>}
      <Button type="submit" disabled={loading} className="mt-4">{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Upload"}</Button>
    </form>
  );
}
