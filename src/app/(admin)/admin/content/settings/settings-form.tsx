"use client";

// Engine-wide settings. The pause switch and auto-publish flag are the two
// that change behaviour outside this screen, so both say plainly what they do.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { DISPLAY_TIME_ZONE } from "@/lib/format";
import { updateContentSettings, type ContentSettingsInput } from "../actions";
import { ReadOnlyFieldset } from "@/components/admin/admin-capabilities";
import { adminActionMessage } from "@/lib/admin-action-error";

const MESSAGES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only ABCAC staff can change these settings.",
  invalid_gap: "The no-repeat window must be between 0 and 365 days.",
  invalid_horizon: "The planning horizon must be between 1 and 730 days.",
  invalid_email: "That does not look like an email address.",
};

export function ContentSettingsForm({
  initial,
  timezone,
}: {
  initial: ContentSettingsInput;
  /** The engine's stored zone, shown but not editable. */
  timezone: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function set<K extends keyof ContentSettingsInput>(key: K, value: ContentSettingsInput[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  }

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const res = await updateContentSettings(form);
      if (res.ok) {
        setSaved(true);
        router.refresh();
      } else {
        setError(MESSAGES[res.error] ?? adminActionMessage(res.error));
      }
    });
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-5">
      {error ? (
        <p className="mb-4 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-sm font-semibold text-accent">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          Settings saved.
        </p>
      ) : null}

      {/* Write gate — branch 2 (admin-capabilities.tsx): these fields show the
          engine's stored configuration, so they stay on screen and go dead. */}
      <ReadOnlyFieldset action="Changing the content settings">
        <div className="space-y-5">
          <div className="block">
            <span className="text-sm font-semibold">Time zone</span>
            <span className="mt-0.5 block text-xs text-muted">
              Every cadence time is a wall-clock time in this zone, and the calendar reads in it.
              Fixed to ABCAC&apos;s operating zone, which the whole portal renders in — changing it
              here would shift future scheduling and silently re-label every item already on the
              calendar, leaving this screen disagreeing with the rest of the console.
            </span>
            <p className="mt-1.5 w-full max-w-sm rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink/80">
              {timezone}
              {timezone !== DISPLAY_TIME_ZONE ? (
                <span className="ml-2 font-sans text-xs font-semibold text-accent">
                  differs from the portal&apos;s display zone
                </span>
              ) : null}
            </p>
          </div>

          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={form.paused}
              onChange={(e) => set("paused", e.target.checked)}
              className="mt-1 h-4 w-4 accent-[#7B1F1F]"
            />
            <span>
              <span className="text-sm font-semibold">Pause the engine</span>
              <span className="mt-0.5 block text-xs text-muted">
                Dates stay on the calendar, but nothing is generated or published while this is on.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={form.autoPublish}
              onChange={(e) => set("autoPublish", e.target.checked)}
              className="mt-1 h-4 w-4 accent-[#7B1F1F]"
            />
            <span>
              <span className="text-sm font-semibold">Publish approved items automatically</span>
              <span className="mt-0.5 block text-xs text-muted">
                When on, an approved item goes out at its scheduled time without a further click.
                Publishing is not built yet, so this has no effect until that ships.
              </span>
            </span>
          </label>

          <div className="grid gap-5 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-semibold">No-repeat window (days)</span>
              <span className="mt-0.5 block text-xs text-muted">
                No two items share a topic inside this window. Raising it needs a bigger topic pool.
              </span>
              <input
                type="number"
                min={0}
                max={365}
                value={form.minTopicGapDays}
                onChange={(e) => set("minTopicGapDays", Number(e.target.value))}
                className="mt-1.5 block w-full max-w-[9rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>

            <label className="block">
              <span className="text-sm font-semibold">Planning horizon (days)</span>
              <span className="mt-0.5 block text-xs text-muted">
                How far ahead “Fill calendar” lays out dates.
              </span>
              <input
                type="number"
                min={1}
                max={730}
                value={form.planningHorizonDays}
                onChange={(e) => set("planningHorizonDays", Number(e.target.value))}
                className="mt-1.5 block w-full max-w-[9rem] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-sm font-semibold">Failure alert email</span>
            <span className="mt-0.5 block text-xs text-muted">
              Where to write when a publish fails. Leave empty for no alerts.
            </span>
            <input
              type="email"
              value={form.alertEmail}
              onChange={(e) => set("alertEmail", e.target.value)}
              placeholder="staff@abcac.org"
              className="mt-1.5 block w-full max-w-sm rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </label>

          <label className="block">
            <span className="text-sm font-semibold">Image style guide</span>
            <span className="mt-0.5 block text-xs text-muted">
              Added to every illustration prompt. Image generation is not built yet.
            </span>
            <textarea
              rows={4}
              value={form.imageStyleGuide}
              onChange={(e) => set("imageStyleGuide", e.target.value)}
              placeholder="e.g. Warm, documentary photography. Real workplaces, no stock-photo gloss. No text in the image. No identifiable faces."
              className="mt-1.5 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink"
            />
          </label>
        </div>

        <Button className="mt-6" size="sm" disabled={pending} onClick={save}>
          {pending ? "Saving…" : "Save settings"}
        </Button>
      </ReadOnlyFieldset>
    </div>
  );
}
