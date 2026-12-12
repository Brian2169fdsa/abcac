// ABCAC — where an application stands, drawn for STAFF.
//
// The member's own timeline lives in src/app/(portal)/account/applications
// /page.tsx and is not touched by this file. Both read their stages from
// `APPLICATION_STAGES` in src/lib/application-stages.ts, which is the point:
// an administrator on the phone to a member is now looking at the same ladder
// the member is looking at, not at a dropdown containing the word
// `under_review`.
//
// WHAT THIS COMPONENT REFUSES TO DRAW. A trail with nothing lit, or with the
// first rung lit, on a status it could not read. `stageIndex(null)` is 0 and
// `stageIndex("something_else")` is 0, so the naive rendering of a dropped
// error is a confident "Submitted" — the claim that a packet is in ABCAC's
// queue, made on a read that returned nothing. `applicationStageView` is what
// separates those cases and this component renders every branch it returns.
//
// PLAIN FUNCTION, NO HOOKS, ON PURPOSE. It is rendered inside a server
// component and it is walked by the test suite's deep element walker, which
// CALLS a function component to see what it prints. A hook here would make it
// throw under that walker, the walker would degrade to reading props, and the
// whole-screen absence assertions would silently stop covering this file.

import { AlertTriangle, Check, X } from "lucide-react";
import {
  APPLICATION_STAGES,
  APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE,
  APPLICATION_STAGE_UNREADABLE_STAFF_NOTE,
  applicationStageView,
} from "@/lib/application-stages";

/** The amber "we could not say" header, shared by both fault branches. */
function FaultBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
      <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
      {label}
    </span>
  );
}

/**
 * The three-rung trail for a status that sits on it.
 *
 * Compact by comparison with the member's: this renders inside a console table
 * cell, so the rungs are small and the labels sit under them only on the wider
 * breakpoints. The ORDER and the LABELS are the member's, from the shared
 * tuple — only the size differs.
 */
function Rungs({ index, complete }: { index: number; complete: boolean }) {
  return (
    <ol className="flex items-center" aria-label="Application stage">
      {APPLICATION_STAGES.map((label, i) => {
        const done = i < index;
        const current = i === index && !complete;
        const filled = done || (i <= index && complete);
        return (
          <li key={label} className="flex items-center last:flex-none">
            <div className="flex flex-col items-center">
              <span
                className={`flex h-6 w-6 items-center justify-center rounded-full border-2 text-[10px] font-bold ${
                  filled
                    ? "border-brand bg-brand text-white"
                    : current
                      ? "border-brand text-brand"
                      : "border-line text-muted"
                }`}
              >
                {filled ? <Check className="h-3 w-3" aria-hidden /> : i + 1}
              </span>
              <span
                className={`mt-1 hidden whitespace-nowrap text-[10px] font-semibold lg:block ${
                  filled || current ? "text-ink" : "text-muted"
                }`}
              >
                {label}
              </span>
            </div>
            {i < APPLICATION_STAGES.length - 1 && (
              <span className={`mx-1.5 h-0.5 w-5 ${i < index ? "bg-brand" : "bg-line"}`} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Where one application stands.
 *
 * `readFailed` is the caller's answer to "could you read this row's status at
 * all?". It is not derivable here: a failed read and a row holding NULL both
 * arrive as `status === null`, and only the caller holds the `error` that tells
 * them apart.
 */
export function ApplicationStageTrail({
  status,
  readFailed = false,
}: {
  status: string | null;
  readFailed?: boolean;
}) {
  const view = applicationStageView(status, { readFailed });

  if (view.kind === "unreadable") {
    return (
      <div className="max-w-xs">
        <FaultBadge label="Stage could not be read" />
        <p className="mt-1.5 text-[11px] leading-4 text-muted">
          {APPLICATION_STAGE_UNREADABLE_STAFF_NOTE}
        </p>
      </div>
    );
  }

  if (view.kind === "unplaceable") {
    return (
      <div className="max-w-xs">
        <FaultBadge label="Stage not recognised" />
        <p className="mt-1.5 text-[11px] leading-4 text-muted">
          {APPLICATION_STAGE_UNPLACEABLE_STAFF_NOTE}
        </p>
      </div>
    );
  }

  if (view.kind === "draft") {
    return (
      <p className="text-xs text-muted">Draft — not yet submitted to ABCAC.</p>
    );
  }

  if (view.kind === "rejected") {
    return (
      <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600">
        <X className="h-3.5 w-3.5" aria-hidden />
        Not approved
      </p>
    );
  }

  return <Rungs index={view.index} complete={view.complete} />;
}
