"use client";

import { useCanWrite, ReadOnlyNotice } from "@/components/admin/admin-capabilities";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";

const UPDATE_FAILED = "That change could not be saved. Please try again, and contact ABCAC if it keeps happening.";

function FulfillRequestButtonControl({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase
        .from("document_requests")
        .update({ status: "fulfilled", fulfilled_at: new Date().toISOString() })
        .eq("id", id);
      if (error) {
        alert(logAndMask("admin-fulfill-request", error, UPDATE_FAILED));
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button size="sm" variant="primary" onClick={onClick} disabled={busy}>
      Fulfill
    </Button>
  );
}

/**
 * Write gate. Calls the one hook unconditionally and then mounts the control or
 * the notice, so FulfillRequestButtonControl's own hook order is untouched. The limited-staff
 * tier holds SELECT-only RLS policies: its writes here would fail, and an
 * UPDATE would fail SILENTLY (no rows matched, no error), so the control is not
 * drawn for it at all.
 */
export function FulfillRequestButton(props: React.ComponentProps<typeof FulfillRequestButtonControl>) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Fulfilling requests" />;
  return <FulfillRequestButtonControl {...props} />;
}
