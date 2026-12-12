"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { linkLegacyRecord } from "@/app/(admin)/admin/approvals/link-legacy-record";
import { ReadOnlyNotice, useCanWrite } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session expired — sign in again.",
  forbidden: "Only ABCAC admins can link roster records.",
  record_not_found: "That roster record no longer exists.",
  already_claimed: "That roster record is already linked to a different account.",
  lookup_failed: "Could not read the roster just now. Try again.",
  link_failed: "Could not link the record just now. Try again.",
  bad_request: "Could not link the record — missing details.",
};

/** Staff action on /admin/approvals: tie this signup to the legacy roster
 *  record shown beside it, so the Legacy page stops reporting the person as
 *  having no account and the invite scripts stop queueing them a second one. */
interface LinkLegacyRecordButtonProps {
  memberId: string;
  legacyRecordId: string;
  /** A name-only or contested match: ask before linking. */
  needsConfirmation?: boolean;
}

function LinkLegacyRecordButtonControl({
  memberId,
  legacyRecordId,
  needsConfirmation = false,
}: LinkLegacyRecordButtonProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onClick() {
    setError(null);
    if (
      needsConfirmation &&
      !window.confirm(
        "This record matched on name only, and more than one person on the roster carries that name. Link it to this account anyway?",
      )
    ) {
      return;
    }
    startTransition(async () => {
      const result = await linkLegacyRecord(memberId, legacyRecordId);
      if (result.ok) router.refresh();
      else setError(MESSAGES[result.error] ?? adminActionMessage(result.error));
    });
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className="rounded-full border border-line px-2.5 py-1 text-xs font-semibold text-ink transition-colors hover:bg-bg disabled:opacity-60"
      >
        {pending ? "Linking…" : "Link this record"}
      </button>
      {error ? <span className="text-xs font-semibold text-red-600">{error}</span> : null}
    </span>
  );
}

/** Write gate — branch 1 (a bare action button; see admin-capabilities.tsx). */
export function LinkLegacyRecordButton(props: LinkLegacyRecordButtonProps) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Linking a roster record" />;
  return <LinkLegacyRecordButtonControl {...props} />;
}
