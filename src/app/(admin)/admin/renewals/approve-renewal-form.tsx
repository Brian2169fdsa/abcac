"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { approveRenewal } from "./actions";

const field =
  "w-full rounded-lg border border-line bg-bg px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/**
 * "Approve renewal" for one credential on the Renewals page. Shows staff
 * exactly what will happen (old date → new date, which fee it rests on, any CEU
 * shortfall) before they confirm. The server action re-checks the staff role
 * and every rule again — nothing here is trusted.
 */
export function ApproveRenewalForm({
  certificationId,
  memberId,
  memberName,
  credential,
  currentExpiration,
  newExpiration,
  cycleMonths,
  feeSummary,
  ceuShortfall,
}: {
  certificationId: string;
  memberId: string;
  memberName: string;
  /** e.g. "CAC #1042". */
  credential: string;
  /** Formatted for display. */
  currentExpiration: string;
  newExpiration: string;
  cycleMonths: number;
  /** The renewal fee on file ("$150.00 paid May 1, 2026"), or null when none is. */
  feeSummary: string | null;
  /** Plain-English CEU shortfall, or null when the requirement is met. */
  ceuShortfall: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ newExpiration: string; warning?: string } | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending || done) return;
    setError("");
    if (!feeSummary && !override) {
      setError("No renewal fee is on file. Record the payment first, or tick the box below and give the reason.");
      return;
    }
    if (!feeSummary && reason.trim().length < 10) {
      setError("Give the reason for approving without a renewal fee (at least 10 characters).");
      return;
    }
    startTransition(async () => {
      try {
        const result = await approveRenewal({
          certificationId,
          memberId,
          overrideUnpaid: !feeSummary && override,
          overrideReason: !feeSummary && override ? reason : null,
        });
        if (!result.ok) {
          setError(result.message);
          return;
        }
        setDone({ newExpiration: result.newExpiration, warning: result.warning });
        setOpen(false);
        router.refresh();
      } catch {
        setError("The renewal could not be saved. Check your connection, reload the page and look at the expiration date before trying again.");
      }
    });
  }

  if (done) {
    return (
      <div className="text-sm">
        <span className="font-semibold text-success">Renewed. The member has been notified.</span>
        {done.warning && <p className="mt-1 max-w-xs text-xs text-red-600">{done.warning}</p>}
      </div>
    );
  }

  if (!open) {
    return (
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        Approve renewal
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="min-w-[18rem] max-w-sm space-y-3 whitespace-normal rounded-xl border border-line bg-bg p-4 text-left">
      <div className="text-sm font-semibold text-ink">Approve renewal — {credential}</div>
      <p className="text-sm text-ink">
        {memberName}&apos;s expiration date moves from <strong>{currentExpiration}</strong> to <strong>{newExpiration}</strong> ({cycleMonths}-month renewal cycle). The member is notified and emailed.
      </p>
      {feeSummary ? (
        <p className="text-sm text-success">Renewal fee on file: {feeSummary}.</p>
      ) : (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3">
          <p className="text-sm text-amber-900">No renewal fee is on file for this credential for this cycle. Record the check or money order first.</p>
          <label className="flex items-start gap-2 text-sm text-amber-900">
            <input type="checkbox" className="mt-1" checked={override} onChange={(e) => setOverride(e.target.checked)} disabled={pending} />
            <span>Approve without a recorded renewal fee</span>
          </label>
          {override && (
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-amber-900">Reason (required, kept in the audit log)</span>
              <textarea className={field} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} disabled={pending} />
            </label>
          )}
        </div>
      )}
      {ceuShortfall && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Continuing education is not complete: {ceuShortfall}. Approving does not check this for you.</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Confirm renewal"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => { setOpen(false); setError(""); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
