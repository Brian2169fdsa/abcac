"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, ScanLine, Sparkles } from "lucide-react";
import type { DigitalFormDocument } from "@/lib/digital-form-types";
import type { PaperExtractionJobView } from "@/lib/paper-extraction-jobs";
import { Button } from "@/components/ui/button";
import {
  applyPaperExtraction,
  getPaperExtractionStatus,
  retryPaperExtraction,
  startPaperExtraction,
} from "@/app/(portal)/account/forms/actions";

// ABCAC — "we can type this up for you" on the member's packet page.
//
// The member has uploaded the paper packet they filled in by hand. This panel
// is the whole visible path from that upload to a digital application:
//
//   Read my packet  →  queued  →  reading your pages  →  we read N answers
//                                      ↓ failed (file kept, retry offered)
//   Put these answers in my application  →  the digital forms, filled in,
//   flagged lines first, submitted through the normal Submit button.
//
// Everything the member reads here is plain language that comes from the job
// row (src/lib/paper-extraction-jobs.ts). No database text, no provider error
// and no model output other than the member's own answers ever reaches this
// component.

const POLL_MS = 5000;

function bandCopy(band: PaperExtractionJobView["flagged"][number]["band"], confidence: number | null): string {
  if (band === "unreadable") return "No confidence score — check this one";
  const percent = confidence === null ? null : Math.round(confidence * 100);
  return percent === null ? "Check this one" : `We are only ${percent}% sure — check this one`;
}

export function PaperExtractionPanel({
  workflowKey,
  applicationId,
  paperPath,
  paperName,
  initialJob,
  locked = false,
  onApplied,
}: {
  workflowKey: string;
  applicationId: string | null;
  /** Storage path of the scan the member already uploaded, if any. */
  paperPath: string | null;
  paperName: string | null;
  /** The member's most recent reading of this packet, from the server. */
  initialJob: PaperExtractionJobView | null;
  locked?: boolean;
  /**
   * Called with the member's packet, and the packet row it was saved to, once
   * the answers have been written in.
   */
  onApplied?: (documents: DigitalFormDocument[], applicationId: string) => void;
}) {
  const [job, setJob] = useState<PaperExtractionJobView | null>(initialJob);
  const [busy, setBusy] = useState<"start" | "apply" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showFlagged, setShowFlagged] = useState(true);
  // A poll must never outlive the component or stack up behind a slow request.
  const polling = useRef(false);

  const working = job?.status === "queued" || job?.status === "running";

  const poll = useCallback(async (jobId: string) => {
    if (polling.current) return;
    polling.current = true;
    try {
      const result = await getPaperExtractionStatus(jobId);
      if (result.ok) setJob(result.job);
    } finally {
      polling.current = false;
    }
  }, []);

  useEffect(() => {
    if (!job || !working) return;
    const id = job.id;
    const timer = setInterval(() => void poll(id), POLL_MS);
    return () => clearInterval(timer);
  }, [job, working, poll]);

  async function start() {
    if (!paperPath) return;
    setBusy("start");
    setError(null);
    setMessage(null);
    const result = await startPaperExtraction({ applicationId, workflowKey, storagePath: paperPath, fileName: paperName });
    if (!result.ok) setError(result.error);
    else {
      setJob(result.job);
      setMessage(result.message ?? null);
    }
    setBusy(null);
  }

  async function retry() {
    if (!job) return;
    setBusy("retry");
    setError(null);
    setMessage(null);
    const result = await retryPaperExtraction(job.id);
    if (!result.ok) setError(result.error);
    else {
      setJob(result.job);
      setMessage(result.message ?? null);
    }
    setBusy(null);
  }

  async function apply() {
    if (!job) return;
    setBusy("apply");
    setError(null);
    setMessage(null);
    const result = await applyPaperExtraction(job.id);
    if (!result.ok) setError(result.error);
    else {
      setJob(result.job);
      setMessage(result.message);
      if (result.documents && onApplied) onApplied(result.documents, result.applicationId);
    }
    setBusy(null);
  }

  if (locked) return null;

  const summary = job?.summary ?? null;

  return (
    <div className="rounded-2xl border border-info/30 bg-info/[0.04] p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <p className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-info">
            <Sparkles className="h-4 w-4" aria-hidden /> Save yourself the typing
          </p>
          <h3 className="mt-1 text-xl">Let us read your completed paper packet</h3>
          <p className="mt-2 text-sm text-muted">
            Upload the packet you filled in by hand and we will read the answers off your pages into the digital
            forms for you. Nothing is submitted: you check every answer first — we flag anything we were not sure
            about — and then press Submit yourself. Your file stays private to your account.
          </p>
        </div>
        {!job && (
          <Button type="button" onClick={start} disabled={!paperPath || busy !== null}>
            {busy === "start" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ScanLine className="h-4 w-4" aria-hidden />}
            Read my uploaded packet
          </Button>
        )}
      </div>

      {!paperPath && !job && (
        <p className="mt-4 rounded-xl border border-dashed border-line bg-surface p-4 text-sm text-muted">
          Choose <span className="font-semibold text-ink">Paper upload</span> at the top of this page and upload your
          completed packet first — then this button will read it for you.
        </p>
      )}

      {job && (
        <div className="mt-5 rounded-xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              {job.status === "done" ? (
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden />
              ) : job.status === "failed" ? (
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden />
              ) : (
                <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-info" aria-hidden />
              )}
              <div>
                <p className="text-sm font-semibold text-ink">
                  {job.status === "queued"
                    ? "Queued"
                    : job.status === "running"
                      ? "Reading your pages"
                      : job.status === "done"
                        ? "We read your packet"
                        : "We could not finish reading your packet"}
                  {job.fileName ? ` · ${job.fileName}` : ""}
                </p>
                <p className="mt-1 max-w-2xl text-sm text-muted">{job.message}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {job.status === "failed" && job.canRetry && (
                <Button type="button" variant="outline" size="sm" onClick={retry} disabled={busy !== null}>
                  {busy === "retry" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
                  Try reading it again
                </Button>
              )}
              {job.status === "done" && !job.appliedAt && (
                <Button type="button" size="sm" onClick={apply} disabled={busy !== null}>
                  {busy === "apply" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  Put these answers in my application
                </Button>
              )}
            </div>
          </div>

          {summary && (
            <dl className="mt-4 grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-line bg-bg p-3">
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Answers read</dt>
                <dd className="mt-1 text-lg font-bold text-ink">{summary.filled}</dd>
              </div>
              <div className="rounded-lg border border-line bg-bg p-3">
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Left blank</dt>
                <dd className="mt-1 text-lg font-bold text-ink">{summary.blank}</dd>
              </div>
              <div className="rounded-lg border border-line bg-bg p-3">
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Flagged to check</dt>
                <dd className="mt-1 text-lg font-bold text-ink">{summary.lowConfidence}</dd>
              </div>
              <div className="rounded-lg border border-line bg-bg p-3">
                <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">Signatures on paper</dt>
                <dd className="mt-1 text-lg font-bold text-ink">
                  {summary.signaturesFound} of {summary.signatureLines}
                </dd>
              </div>
            </dl>
          )}

          {summary && (
            <p className="mt-3 text-xs text-muted">
              A line you left blank on paper stays blank here — we never fill one in for you. Signature lines are
              recorded as &ldquo;Signed on paper&rdquo; with the page number; your signature itself is never copied.
              {job.appliedAt ? " These answers are already in your draft — open the digital forms above to check them." : ""}
            </p>
          )}

          {job.flagged.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <button
                type="button"
                onClick={() => setShowFlagged((open) => !open)}
                className="flex w-full items-center justify-between gap-3 text-left"
              >
                <span className="text-sm font-semibold text-amber-900">
                  {job.flagged.length} {job.flagged.length === 1 ? "answer" : "answers"} to check against your pages
                </span>
                <span className="text-xs font-semibold text-amber-900">{showFlagged ? "Hide" : "Show"}</span>
              </button>
              {showFlagged && (
                <ul className="mt-3 space-y-2">
                  {job.flagged.map((field) => (
                    <li key={`${field.formKey}-${field.fieldId}`} className="rounded-lg border border-amber-200 bg-white p-3 text-sm">
                      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                        {field.formTitle} · page {field.page} · {field.sectionTitle}
                      </p>
                      <p className="mt-1 font-semibold text-ink">{field.label}</p>
                      <p className="mt-1 text-muted">
                        We read: <span className="font-semibold text-ink">{field.value}</span>
                      </p>
                      <p className="mt-1 text-xs font-semibold text-amber-800">{bandCopy(field.band, field.confidence)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {error && <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{error}</div>}
      {message && <div className="mt-4 rounded-xl border border-success/20 bg-success/10 p-4 text-sm font-semibold text-success">{message}</div>}
    </div>
  );
}
