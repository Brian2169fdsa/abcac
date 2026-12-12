"use client";

// Per-platform cadence editor. One row per platform, saved independently so a
// mistake in one does not block the others.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { updateCadence, type CadenceInput } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { platformLabel } from "@/lib/content/display";
import { adminActionMessage } from "@/lib/admin-action-error";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NTH_NAMES = ["1st", "2nd", "3rd", "4th", "5th"];

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can change the cadence.",
  invalid_time: "Enter a time as HH:MM.",
  weekly_needs_days: "Pick at least one day of the week.",
  monthly_needs_weekday: "Pick at least one occurrence and a weekday.",
  invalid_frequency: "Choose a weekly or monthly pattern.",
};

function toggle(list: number[], value: number): number[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value].sort((a, b) => a - b);
}

function CadenceRow({ initial }: { initial: CadenceInput }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function set<K extends keyof CadenceInput>(key: K, value: CadenceInput[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  }

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const res = await updateCadence(form);
      if (res.ok) {
        setSaved(true);
        router.refresh();
      } else {
        setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  return (
    <div className="border-b border-line py-5 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold">{platformLabel(form.platform)}</h3>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => set("enabled", e.target.checked)}
            className="h-4 w-4 accent-[#7B1F1F]"
          />
          <span className="font-semibold">{form.enabled ? "Enabled" : "Disabled"}</span>
        </label>
      </div>

      {!form.enabled ? (
        <p className="mt-1 text-xs text-muted">
          Disabled: the planner creates no new slots for this platform. Items already on the
          calendar stay.
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-end gap-4">
        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Pattern
          <select
            value={form.frequency}
            onChange={(e) => set("frequency", e.target.value)}
            className="mt-1 block rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          >
            <option value="weekly">Weekly</option>
            <option value="monthly_nth_dow">Monthly, nth weekday</option>
          </select>
        </label>

        <label className="text-xs font-semibold uppercase tracking-wide text-muted">
          Time
          <input
            type="time"
            value={form.timeOfDay}
            onChange={(e) => set("timeOfDay", e.target.value)}
            className="mt-1 block rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
          />
        </label>
      </div>

      {form.frequency === "weekly" ? (
        <fieldset className="mt-3">
          <legend className="text-xs font-semibold uppercase tracking-wide text-muted">
            Days of the week
          </legend>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {DAY_NAMES.map((name, dow) => {
              const on = form.daysOfWeek.includes(dow);
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => set("daysOfWeek", toggle(form.daysOfWeek, dow))}
                  aria-pressed={on}
                  className={
                    "min-w-[3.1rem] rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors " +
                    (on
                      ? "border-brand bg-brand text-white"
                      : "border-line bg-surface text-muted hover:border-brand hover:text-brand")
                  }
                >
                  {name}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <fieldset>
            <legend className="text-xs font-semibold uppercase tracking-wide text-muted">
              Which occurrences
            </legend>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {NTH_NAMES.map((name, i) => {
                const nth = i + 1;
                const on = form.nthOccurrences.includes(nth);
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => set("nthOccurrences", toggle(form.nthOccurrences, nth))}
                    aria-pressed={on}
                    className={
                      "min-w-[3.1rem] rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors " +
                      (on
                        ? "border-brand bg-brand text-white"
                        : "border-line bg-surface text-muted hover:border-brand hover:text-brand")
                    }
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <label className="text-xs font-semibold uppercase tracking-wide text-muted">
            Weekday
            <select
              value={form.weekday ?? ""}
              onChange={(e) => set("weekday", e.target.value === "" ? null : Number(e.target.value))}
              className="mt-1 block rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink"
            >
              <option value="">Choose…</option>
              {DAY_NAMES.map((name, dow) => (
                <option key={name} value={dow}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {error ? (
        <p className="mt-3 text-sm font-semibold text-accent">{error}</p>
      ) : null}
      {saved ? (
        <p className="mt-3 text-sm font-semibold text-emerald-700">Saved.</p>
      ) : null}

      <Button size="sm" variant="outline" className="mt-3" disabled={pending} onClick={save}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}

export function CadenceForm({ rows }: { rows: CadenceInput[] }) {
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-line bg-surface p-5 text-sm text-muted">
        No cadence rows found. They are seeded by migration 071 — if this is empty, that migration
        has not been applied to this environment yet, and the planner is falling back to the
        built-in defaults.
      </p>
    );
  }
  return (
    // Write gate — branch 2 (admin-capabilities.tsx): each row shows the
    // cadence actually stored for that platform, so the rows stay.
    <ReadOnlyFieldset action="Changing the cadence">
      <div className="rounded-xl border border-line bg-surface px-5">
        {rows.map((row) => (
          <CadenceRow key={row.platform} initial={row} />
        ))}
      </div>
    </ReadOnlyFieldset>
  );
}
