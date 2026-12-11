"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { setApplicationStatus } from "../actions";

const STATUSES: { value: string; label: string }[] = [
  { value: "submitted", label: "Submitted" },
  { value: "under_review", label: "Under review" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Not approved" },
];

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to do that.",
};

const field = "w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/**
 * Decide an application on its own page: pick the status and write the note
 * the member will read. Both are saved together by setApplicationStatus
 * (staff-gated and audited there), so the member's notification carries the
 * note. A decision of "Not approved" needs a note.
 */
export function ApplicationDecisionForm({
  id,
  status,
  note,
  feeUnpaid = false,
}: {
  id: string;
  status: string | null;
  /** The note currently on the application (applications.admin_notes). */
  note: string | null;
  /** True when this application type carries a fee that has not been recorded. */
  feeUnpaid?: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(status ?? "submitted");
  const [text, setText] = useState(note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Follow the server state after a refresh (e.g. a colleague decided it).
  useEffect(() => setValue(status ?? "submitted"), [status]);
  useEffect(() => setText(note ?? ""), [note]);

  const changed = value !== (status ?? "submitted") || text.trim() !== (note ?? "").trim();
  const options = STATUSES.some((s) => s.value === value) ? STATUSES : [{ value, label: value.replace(/_/g, " ") }, ...STATUSES];

  async function save() {
    setError(null);
    setSaved(false);
    if (value === "rejected" && !text.trim()) {
      setError("Write a note telling the member why the application was not approved.");
      return;
    }
    setBusy(true);
    try {
      const res = await setApplicationStatus(id, value, text);
      if (!res.ok) setError(res.message ?? ERRORS[res.error] ?? `The decision could not be saved: ${res.error}`);
      else setSaved(true);
    } catch {
      setError("The decision could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  return (
    <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-base font-semibold">Decision</h2>
      <label className="mt-3 block">
        <span className="mb-1 block text-xs font-semibold text-muted">Status</span>
        <select value={value} onChange={(e) => setValue(e.target.value)} className={`${field} h-10`} disabled={busy}>
          {options.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
      <label className="mt-3 block">
        <span className="mb-1 block text-xs font-semibold text-muted">Note to the member{value === "rejected" ? " (required)" : " (optional)"}</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={2000} className={`${field} py-2`} disabled={busy} placeholder="The member reads this note in their notification and on their Application Status page." />
      </label>
      <p className="mt-2 text-xs text-muted">The member is notified when the status changes. Do not put internal comments here.</p>
      {feeUnpaid && value === "approved" && status !== "approved" && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">No fee is recorded for this application. A fee can only be recorded while it is submitted or under review, so record the check or money order before approving.</p>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {saved && !error && <p className="mt-2 text-sm text-success">Saved.</p>}
      <div className="mt-3">
        <Button size="sm" onClick={save} disabled={busy || !changed}>{busy ? "Saving…" : "Save decision"}</Button>
      </div>
    </div>
  );
}
