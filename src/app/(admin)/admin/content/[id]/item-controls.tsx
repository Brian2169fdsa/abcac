"use client";

// Reschedule / skip / un-skip controls for one content item.
//
// The datetime input is a WALL-CLOCK time in the engine's zone. The server
// action converts it to the stored UTC instant, so staff never do zone maths —
// they type the Phoenix time they see on the calendar.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { rescheduleContentItem, skipContentItem, unskipContentItem } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can change the content calendar.",
  invalid_datetime: "That is not a valid date and time.",
  reason_required: "Please say why this item is being skipped.",
  reason_too_long: "Keep the reason under 500 characters.",
  not_reschedulable:
    "This item can no longer be moved — a published item keeps the date it actually went out on.",
  not_skippable:
    "This item can no longer be skipped — it has already been published.",
  not_skipped: "This item is not skipped.",
  bad_request: "Something was missing from that request.",
};

const explain = (code: string) => MESSAGES[code] ?? adminActionMessage(code);

export function ItemControls({
  itemId,
  initialLocalDateTime,
  zoneLabel,
  status,
}: {
  itemId: string;
  initialLocalDateTime: string;
  zoneLabel: string;
  status: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [when, setWhen] = useState(initialLocalDateTime);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function act(run: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await run();
      if (res.ok) {
        setNotice(done);
        router.refresh();
      } else {
        setError(explain(res.error));
      }
    });
  }

  if (status === "published") {
    return (
      <p className="rounded-xl border border-line bg-bg px-4 py-3 text-sm text-muted">
        This item is published. Its date is a record of when it went out, so it cannot be moved or
        skipped here.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {error ? (
        <p className="rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-sm font-semibold text-accent">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          {notice}
        </p>
      ) : null}

      {/* Write gate — branch 2 (admin-capabilities.tsx): the current date and
          the skip reason are the record, so the controls stay and go dead.

          This wrapper is the WHOLE gate. There is deliberately no `canEdit`
          prop: a boolean threaded in from the page would be a second
          definition of "may write", and the one this component shipped with
          was fed a bare `canEdit` at its only call site — JSX shorthand for
          `true` — so every `!canEdit` in here was permanently false and the
          four guards that looked like the gate were dead. `disabled` below is
          about work in flight only; the capability is read once, by the
          fieldset, from the provider in the admin layout. */}
      <ReadOnlyFieldset action="Rescheduling and skipping items">
        {status === "skipped" ? (
          <div>
            <h3 className="text-sm font-bold">Skipped</h3>
            <p className="mt-1 text-sm text-muted">
              Putting it back sets the status to <span className="font-semibold">planned</span>. If it
              had been approved before, it will need approving again.
            </p>
            <Button
              size="sm"
              variant="outline"
              className="mt-3"
              disabled={pending}
              onClick={() => act(() => unskipContentItem(itemId), "Back on the calendar as planned.")}
            >
              {pending ? "Working…" : "Put back on the calendar"}
            </Button>
          </div>
        ) : (
          <>
            <div>
              <h3 className="text-sm font-bold">Reschedule</h3>
              <p className="mt-1 text-xs text-muted">
                Time is {zoneLabel}. The planner will not refill the original slot.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  type="datetime-local"
                  value={when}
                  disabled={pending}
                  onChange={(e) => setWhen(e.target.value)}
                  className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
                  aria-label={`New date and time (${zoneLabel})`}
                />
                <Button
                  size="sm"
                  disabled={pending || when === initialLocalDateTime || !when}
                  onClick={() =>
                    act(() => rescheduleContentItem(itemId, when), "Moved to the new date.")
                  }
                >
                  {pending ? "Saving…" : "Move"}
                </Button>
              </div>
            </div>

            <div className="border-t border-line pt-5">
              <h3 className="text-sm font-bold">Skip this item</h3>
              <p className="mt-1 text-xs text-muted">
                It stays on the calendar, struck through, and nothing will be generated or published
                for it. A reason is required.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={reason}
                  disabled={pending}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why is this being skipped?"
                  className="min-w-[18rem] flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
                  aria-label="Reason for skipping"
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending || !reason.trim()}
                  onClick={() => act(() => skipContentItem(itemId, reason), "Item skipped.")}
                >
                  {pending ? "Saving…" : "Skip"}
                </Button>
              </div>
            </div>
          </>
        )}
      </ReadOnlyFieldset>
    </div>
  );
}
