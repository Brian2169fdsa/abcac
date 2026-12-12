"use client";

import { useState, useTransition } from "react";
import { Bell } from "lucide-react";
import { runMemberReminders } from "@/app/(admin)/admin/members/[id]/reminder-actions";
import { ReadOnlyNotice, useCanWrite } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

/**
 * "Run reminders now" — triggers the reminder engine for this member on demand.
 * Only delivers what's actually due (and is deduped), so it's safe to click. The
 * daily cron does the same automatically; this is for running it immediately.
 *
 * It obeys the same send policy as the cron (src/lib/reminder-policy.ts): in the
 * shipped dry-run mode nothing is delivered and the result says so.
 */
function SendReminderButtonControl({ memberId }: { memberId: string }) {
  const [pending, startTransition] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  function run() {
    setMsg(null);
    // `pending` from useTransition is the only in-flight flag: it is what the
    // button reads. A second piece of state here was written and never read.
    startTransition(async () => {
      const res = await runMemberReminders(memberId);
      if (res.ok) {
        setIsError(false);
        // The action reports what the current send mode actually did — in the
        // shipped dry-run mode that is "nothing was sent", said plainly.
        setMsg(res.note);
      } else {
        setIsError(true);
        setMsg(adminActionMessage(res.error));
      }
    });
  }

  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-ink">Reminders</div>
          <p className="mt-0.5 text-xs text-muted">
            Run any due renewal, CEU, document, or task reminders for this member now. What is actually
            delivered depends on the portal&apos;s reminder send mode, and the result below says which.
          </p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={pending}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-brand-600 disabled:opacity-50"
        >
          <Bell className="h-4 w-4" aria-hidden />
          {pending ? "Running…" : "Run reminders now"}
        </button>
      </div>
      {msg && (
        <p className={`mt-2 text-xs ${isError ? "text-brand" : "text-success"}`}>{msg}</p>
      )}
    </div>
  );
}

/**
 * Write gate — branch 1 (see admin-capabilities.tsx). The card around the button
 * is static prose about what the reminder run does, not a record, so hiding it
 * takes no information off the page.
 */
export function SendReminderButton(props: { memberId: string }) {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Running reminders" />;
  return <SendReminderButtonControl {...props} />;
}
