"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { reviewSubmission, type ReviewDecision } from "@/app/(admin)/admin/documents/review-submission";

// Approve / reject / (documents) request a revision / reopen for documents and
// ceu_records. The decision is made by the ADMIN-GATED `reviewSubmission`
// server action, which re-checks the caller's role, refuses a record that is no
// longer in the status shown here, and writes the audit log. The database
// status triggers (migrations 005 + 048) then email and notify the member.
export function ReviewActions({ table, id, status }: { table: "documents" | "ceu_records"; id: string; status: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function set(next: ReviewDecision) {
    let note: string | undefined;
    if (next === "rejected") {
      const entered = window.prompt("Reason (optional, shared with the member). Cancel to go back:");
      if (entered === null) return; // Cancel must not reject the record.
      note = entered.trim() || undefined;
    } else if (next === "needs_revision") {
      const entered = window.prompt("What does the member need to revise? (required, shared with the member). Cancel to go back:");
      if (entered === null) return; // Cancel must not change the record.
      note = entered.trim();
      if (!note) {
        setError("Tell the member what needs to be revised.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await reviewSubmission(table, id, next, status, note);
      if (!res.ok) setError(res.message);
      // Also after a refusal: the list is stale when someone else got there first.
      router.refresh();
    } catch {
      setError("Update failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const message = error && <p role="alert" className="mt-1 max-w-xs text-xs text-red-600">{error}</p>;

  // Same rule as the server: a record with no status is awaiting review.
  if (status === "pending" || status == null) {
    return (
      <div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => set("approved")} disabled={busy}>Approve</Button>
          {table === "documents" && (
            <Button size="sm" variant="outline" onClick={() => set("needs_revision")} disabled={busy}>Needs revision</Button>
          )}
          <Button size="sm" variant="outline" onClick={() => set("rejected")} disabled={busy}>Reject</Button>
        </div>
        {message}
      </div>
    );
  }
  return (
    <div>
      <Button size="sm" variant="ghost" onClick={() => set("pending")} disabled={busy}>Reopen</Button>
      {message}
    </div>
  );
}
