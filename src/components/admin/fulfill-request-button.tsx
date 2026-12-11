"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { fulfillDocumentRequest } from "@/app/(admin)/admin/documents/fulfill-request";

// Marks an open document request fulfilled through the ADMIN-GATED
// `fulfillDocumentRequest` server action (role re-check, open-only, audit log).
export function FulfillRequestButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    setBusy(true);
    setError(null);
    try {
      const res = await fulfillDocumentRequest(id);
      if (!res.ok) {
        // An already-fulfilled / deleted request leaves the open list on the
        // refresh below (taking this button with it), so alert for those.
        if (res.error === "already_decided" || res.error === "not_found") window.alert(res.message);
        else setError(res.message);
      }
      router.refresh();
    } catch {
      setError("Update failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Button size="sm" variant="primary" onClick={onClick} disabled={busy}>
        Fulfill
      </Button>
      {error && <p role="alert" className="mt-1 max-w-xs text-xs text-red-600">{error}</p>}
    </div>
  );
}
