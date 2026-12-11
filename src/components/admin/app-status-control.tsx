"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { setApplicationStatus } from "@/app/(admin)/admin/applications/actions";

const STATUSES = ["submitted", "under_review", "approved", "rejected"];
const field = "h-9 rounded-lg border border-line bg-bg px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const ERRORS: Record<string, string> = {
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "You do not have permission to do that.",
};

// Set an application's status through the setApplicationStatus server action
// (staff-gated and audited there; the migration-005 trigger emails the member
// on change).
export function AppStatusControl({ id, status }: { id: string; status: string | null }) {
  const router = useRouter();
  const [value, setValue] = useState(status ?? "submitted");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Follow the server state after a refresh (e.g. a colleague decided it).
  useEffect(() => setValue(status ?? "submitted"), [status]);

  async function save() {
    setError(null);
    setBusy(true);
    try {
      const res = await setApplicationStatus(id, value);
      if (!res.ok) setError(res.message ?? ERRORS[res.error] ?? `Update failed: ${res.error}`);
    } catch {
      setError("Update failed. Check your connection and try again.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  // A status outside the staff list (e.g. a draft) is shown as it is.
  const options = STATUSES.includes(value) ? STATUSES : [value, ...STATUSES];

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <select value={value} onChange={(e) => setValue(e.target.value)} className={field} aria-label="Application status" disabled={busy}>
          {options.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
        </select>
        <Button size="sm" onClick={save} disabled={busy || value === status}>Save</Button>
      </div>
      {error && <p role="alert" className="max-w-xs text-xs text-red-600">{error}</p>}
    </div>
  );
}
