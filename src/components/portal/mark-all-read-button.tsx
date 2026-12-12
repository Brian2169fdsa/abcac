"use client";

// "Mark all read" control for the Notifications page header. Calls the shared
// markAllReadAction then refreshes so the list + bell badge update in place.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck } from "lucide-react";
import { markAllReadAction } from "@/app/(portal)/account/notifications/actions";

// The action's result was discarded, so a failed write still refreshed the page
// and the button read as having worked while every notification stayed unread.
// The member clicks it again, then emails the administrator. Say so instead —
// the action already returns a masked reason, never the database's own words.
const MARK_ALL_FAILED =
  "We couldn't mark your notifications read just now. They are all still here — please try again.";

export function MarkAllReadButton() {
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();

  const onClick = () =>
    startTransition(async () => {
      // Clear the previous failure so a successful retry leaves nothing behind.
      setNotice(null);
      const result = await markAllReadAction();
      if (!result.ok) {
        setNotice(
          result.error === "not_authenticated"
            ? "Your session has expired. Please sign in again, then try once more."
            : MARK_ALL_FAILED,
        );
        return;
      }
      router.refresh();
    });

  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm font-semibold text-brand shadow-sm transition-colors hover:bg-bg/50 disabled:opacity-60"
      >
        <CheckCheck className="h-4 w-4" aria-hidden />
        {pending ? "Marking…" : "Mark all read"}
      </button>
      {notice && <p role="status" className="mt-1 text-xs text-red-600">{notice}</p>}
    </div>
  );
}
