"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ViewFileButton } from "@/components/view-file-button";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { canConfirmAzbbheApproval, canMarkExamPreRegistered, canStartExamProcessing } from "@/lib/testing-requests";
import { attachAzbbheLetterForStaff, confirmAzbbheApproval, recordExamResult, updateTestingRequest } from "@/app/(admin)/admin/testing/actions";
import { adminActionMessage } from "@/lib/admin-action-error";
import { logAndMask } from "@/lib/member-safe-error";
import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";

export type AdminTestingRequest = {
  id: string;
  member_id: string;
  status: string;
  payment_status: string | null;
  smt_candidate_id: string | null;
  admin_notes: string | null;
  azbbhe_approved: boolean | null;
  azbbhe_reference: string | null;
  azbbhe_letter_path: string | null;
  azbbhe_letter_name: string | null;
  azbbhe_verified_at: string | null;
  exam_date: string | null;
  exam_score: string | null;
  exam_result: string | null;
  exam_score_report_path: string | null;
  exam_score_report_name: string | null;
};

const field = "mt-2 h-11 w-full rounded-xl border border-line bg-bg px-3 outline-none focus:border-brand";

// Staff-facing copy. Names the operation, never a bucket, table, constraint or
// provider code — the detail goes to the browser console via logAndMask.
const UPLOAD_FAILED = "That file could not be attached. Please try again, and contact ABCAC if it keeps happening.";
const RESULT_FAILED = "The exam result could not be saved. Please try again, and contact ABCAC if it keeps happening.";

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so TestingRequestActionsControl's own hook order is untouched.
 *
 * This panel is the one place in the console that wrote to Storage straight
 * from the browser. The limited-staff tier (migration 064) holds SELECT-only
 * policies, so a staff member could fill in an exam score, press Save, and be
 * told nothing useful — the upload is refused and the server action answers
 * "Not authorized." after they have typed the whole thing in. The controls are
 * not drawn for that tier at all.
 */
export function TestingRequestActions(props: React.ComponentProps<typeof TestingRequestActionsControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Processing exam registrations" />;
  return <TestingRequestActionsControl {...props} />;
}

function TestingRequestActionsControl({ request }: { request: AdminTestingRequest }) {
  const router = useRouter();
  const [reference, setReference] = useState(request.smt_candidate_id ?? "");
  const [note, setNote] = useState(request.admin_notes ?? "");
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");

  const processingGate = canStartExamProcessing(request);
  const preRegisterGate = canMarkExamPreRegistered(request);
  const azbbheGate = canConfirmAzbbheApproval(request);

  async function run(next: "processing" | "pre_registered" | "on_hold" | "cancelled") {
    setLoading(next); setError("");
    const result = await updateTestingRequest(request.id, next, reference, note);
    if (!result.ok) setError(adminActionMessage(result.error)); else router.refresh();
    setLoading("");
  }

  async function confirmAzbbhe() {
    setLoading("azbbhe"); setError("");
    const result = await confirmAzbbheApproval(request.id);
    if (!result.ok) setError(adminActionMessage(result.error)); else router.refresh();
    setLoading("");
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-xl">SMT processing</h2>
        {!processingGate.ok && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">{processingGate.reason}</p>}
        <label className="mt-4 block text-sm font-semibold">SMT candidate / registration reference
          <input value={reference} onChange={(event) => setReference(event.target.value)} className={field} />
        </label>
        <label className="mt-4 block text-sm font-semibold">Staff or member-facing note
          <textarea value={note} onChange={(event) => setNote(event.target.value)} className="mt-2 h-28 w-full rounded-xl border border-line bg-bg p-3 outline-none focus:border-brand" />
        </label>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          {request.status !== "processing" && request.status !== "pre_registered" && (
            <Button variant="outline" onClick={() => run("processing")} disabled={Boolean(loading) || !processingGate.ok} title={processingGate.ok ? undefined : processingGate.reason}>
              {loading === "processing" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Start processing"}
            </Button>
          )}
          <Button onClick={() => run("pre_registered")} disabled={Boolean(loading) || !preRegisterGate.ok} title={preRegisterGate.ok ? undefined : preRegisterGate.reason}>
            {loading === "pre_registered" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Mark pre-registered & notify"}
          </Button>
          <Button variant="outline" onClick={() => run("on_hold")} disabled={Boolean(loading)}>
            {loading === "on_hold" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Request information"}
          </Button>
          <Button variant="outline" onClick={() => run("cancelled")} disabled={Boolean(loading)}>
            {loading === "cancelled" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Cancel request"}
          </Button>
        </div>
        {!preRegisterGate.ok && processingGate.ok && <p className="mt-3 text-sm text-muted">{preRegisterGate.reason}</p>}
      </div>

      {request.azbbhe_approved && (
        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-brand" /><h2 className="text-xl">AZBBHE approval</h2></div>
          <dl className="mt-4 space-y-3 text-sm">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Applicant / license number</dt>
              <dd className="mt-1 font-medium text-ink">{request.azbbhe_reference || "Not provided"}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Approval-to-test letter</dt>
              <dd className="mt-1 flex items-center justify-between gap-3 font-medium text-ink">
                <span className="truncate">{request.azbbhe_letter_name || (request.azbbhe_letter_path ? "Uploaded letter" : "Not uploaded")}</span>
                {request.azbbhe_letter_path && <ViewFileButton bucket="member-documents" path={request.azbbhe_letter_path} />}
              </dd>
            </div>
          </dl>
          <StaffAzbbheUpload request={request} />
          {request.azbbhe_verified_at ? (
            <p className="mt-4 rounded-xl bg-brand/10 px-3 py-2 text-sm font-semibold text-brand">Confirmed by ABCAC staff.</p>
          ) : (
            <>
              <p className="mt-4 text-sm text-muted">Check the letter against the applicant or license number, then confirm. Pre-registration stays blocked until you do.</p>
              <Button className="mt-3" onClick={confirmAzbbhe} disabled={Boolean(loading) || !azbbheGate.ok} title={azbbheGate.ok ? undefined : azbbheGate.reason}>
                {loading === "azbbhe" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirm AZBBHE approval"}
              </Button>
              {!azbbheGate.ok && <p className="mt-2 text-sm text-amber-800">{azbbheGate.reason}</p>}
            </>
          )}
        </div>
      )}

      <ExamResultPanel request={request} />
    </div>
  );
}

/**
 * Staff-side upload of the approval letter, for a letter ABCAC holds outside
 * the portal (emailed in, or a member upload that failed) and for requests
 * filed before the member-side upload existed.
 */
function StaffAzbbheUpload({ request }: { request: AdminTestingRequest }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function upload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true); setError("");
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("The letter must be under 10MB.");
      const supabase = createSupabaseBrowserClient();
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
      const path = `${request.member_id}/testing/${request.id}/azbbhe-staff-${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await supabase.storage.from("member-documents").upload(path, file);
      // A StorageError's own text is provider detail — log it, show our words.
      if (uploadError) throw new Error(logAndMask("admin-testing:letter-upload", uploadError, UPLOAD_FAILED));
      const result = await attachAzbbheLetterForStaff(request.id, path, file.name);
      if (!result.ok) throw new Error(adminActionMessage(result.error));
      router.refresh();
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : UPLOAD_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <label className="mt-4 block text-xs font-semibold text-muted">
      {request.azbbhe_letter_path ? "Replace the letter on file" : "Attach a letter ABCAC received outside the portal"}
      <input type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={busy} onChange={upload} className="mt-2 block w-full rounded-xl border border-dashed border-line bg-bg p-2 text-xs font-normal" />
      {busy && <span className="mt-1 block font-normal">Uploading…</span>}
      {error && <span className="mt-1 block font-normal text-red-600">{error}</span>}
    </label>
  );
}

function ExamResultPanel({ request }: { request: AdminTestingRequest }) {
  const router = useRouter();
  const [examDate, setExamDate] = useState(request.exam_date ?? "");
  const [examScore, setExamScore] = useState(request.exam_score ?? "");
  const [examResult, setExamResult] = useState(request.exam_result ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError("");
    try {
      let scoreReportPath: string | undefined;
      let scoreReportName: string | undefined;
      const form = new FormData(event.currentTarget);
      const file = form.getAll("scoreReport").filter((item): item is File => item instanceof File && item.size > 0)[0];
      if (file) {
        if (file.size > 10 * 1024 * 1024) throw new Error("The score report must be under 10MB.");
        const supabase = createSupabaseBrowserClient();
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
        // The member's own folder in the private member-documents bucket, so the
        // member can open their score report by signed URL.
        const path = `${request.member_id}/testing/${request.id}/score-report-${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabase.storage.from("member-documents").upload(path, file);
        if (uploadError) throw new Error(logAndMask("admin-testing:score-upload", uploadError, UPLOAD_FAILED));
        scoreReportPath = path;
        scoreReportName = file.name;
      }
      const result = await recordExamResult(request.id, { examDate, examScore, examResult, scoreReportPath, scoreReportName });
      if (!result.ok) throw new Error(adminActionMessage(result.error));
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : RESULT_FAILED);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-xl">Exam result</h2>
      <p className="mt-1 text-sm text-muted">Enter the score exactly as SMT reported it. The member sees the result as soon as you save it.</p>
      <label className="mt-4 block text-sm font-semibold">Exam date
        <input type="date" value={examDate} onChange={(event) => setExamDate(event.target.value)} className={field} />
      </label>
      <label className="mt-4 block text-sm font-semibold">Score as reported by SMT
        <input value={examScore} onChange={(event) => setExamScore(event.target.value)} className={field} />
      </label>
      <label className="mt-4 block text-sm font-semibold">Pass or fail
        <select value={examResult} onChange={(event) => setExamResult(event.target.value)} className={field}>
          <option value="">Select a result</option>
          <option value="pass">Pass</option>
          <option value="fail">Fail</option>
        </select>
      </label>
      <label className="mt-4 block text-sm font-semibold">SMT score report <span className="font-normal text-muted">(optional)</span>
        <input type="file" name="scoreReport" accept=".pdf,.jpg,.jpeg,.png" className="mt-2 block w-full rounded-xl border border-dashed border-line bg-bg p-3 text-sm font-normal" />
      </label>
      {request.exam_score_report_path && (
        <p className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-bg px-3 py-2 text-sm">
          <span className="truncate">{request.exam_score_report_name || "Score report on file"}</span>
          <ViewFileButton bucket="member-documents" path={request.exam_score_report_path} />
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      <Button type="submit" className="mt-4" disabled={saving}>
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : request.exam_result ? "Update exam result" : "Record exam result"}
      </Button>
    </form>
  );
}
