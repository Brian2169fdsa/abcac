"use client";

// Fills the calendar to the configured horizon. Idempotent — pressing it twice
// creates nothing the second time — so it is safe to offer as a plain button.

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { runPlannerNow } from "./actions";
import type { PlanRunResult } from "@/lib/content/plan-runner";
import { ReadOnlyNotice, useCanWrite } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

function PlannerButtonControl() {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<PlanRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function run() {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const res = await runPlannerNow();
      if (res.ok) setResult(res.result);
      else setError(adminActionMessage(res.error));
    });
  }

  return (
    <div className="min-w-[14rem]">
      <Button size="sm" variant="outline" disabled={pending} onClick={run}>
        {pending ? "Filling…" : "Fill calendar"}
      </Button>

      {error ? (
        <p className="mt-2 text-sm font-semibold text-accent">Could not fill the calendar: {error}</p>
      ) : null}

      {result ? (
        <div className="mt-2 rounded-lg border border-line bg-bg p-3 text-xs">
          <div className="font-semibold uppercase tracking-wide text-muted">Planner result</div>
          <ul className="mt-1 space-y-0.5 text-ink/80">
            <li>
              {result.created} created, {result.existing} already on the calendar
              {result.promosCreated > 0 ? `, ${result.promosCreated} promo posts` : ""}
            </li>
            <li>
              {result.horizonDays}-day horizon · {result.topicPoolSize} active topics
            </li>
            {result.unassignedTopics > 0 ? (
              <li className="font-semibold text-accent">
                {result.unassignedTopics} slot{result.unassignedTopics === 1 ? "" : "s"} could not
                get a topic without repeating one inside the no-repeat window — add topics to the
                backlog, then fill again.
              </li>
            ) : null}
            {result.blogsWithoutPromo > 0 ? (
              <li className="font-semibold text-accent">
                {result.blogsWithoutPromo} blog article
                {result.blogsWithoutPromo === 1 ? "" : "s"} found no same-day or next-day social
                slot to be promoted in.
              </li>
            ) : null}
            {result.paused ? (
              <li className="font-semibold text-accent">
                The engine is paused: dates were laid out, but nothing will be generated or
                published.
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Write gate — branch 1 (a bare action button; see admin-capabilities.tsx). */
export function PlannerButton() {
  const canWrite = useCanWrite();
  if (!canWrite) return <ReadOnlyNotice action="Filling the calendar" />;
  return <PlannerButtonControl />;
}
