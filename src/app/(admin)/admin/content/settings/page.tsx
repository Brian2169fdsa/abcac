// ABCAC — content engine settings: the engine switchboard and the per-platform
// publishing cadence.

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCadence, getContentSettings } from "@/lib/content/settings";
import { factVerificationStatus } from "@/lib/content/facts";
import { AiNotice } from "../ai-notice";
import { ContentTabs } from "../content-tabs";
import { ContentSettingsForm } from "./settings-form";
import { CadenceForm } from "./cadence-form";
import type { CadenceInput } from "../actions";

export const dynamic = "force-dynamic";

/** "HH:MM:SS" (or "HH:MM") from Postgres → the "HH:MM" a time input wants. */
const trimSeconds = (t: string) => t.slice(0, 5);

export default async function AdminContentSettings() {
  const sb = createSupabaseServerClient();
  const [settings, cadence, facts] = await Promise.all([
    getContentSettings(sb),
    getCadence(sb),
    factVerificationStatus(sb),
  ]);

  const rows: CadenceInput[] = cadence.map((rule) => ({
    platform: rule.platform,
    enabled: rule.enabled,
    frequency: rule.frequency,
    daysOfWeek: rule.daysOfWeek,
    nthOccurrences: rule.nthOccurrences,
    weekday: rule.weekday,
    timeOfDay: trimSeconds(rule.timeOfDay),
  }));

  return (
    <div className="px-5 py-8 sm:px-8">
      <h1 className="text-2xl font-bold">Content engine settings</h1>
      <p className="mt-1 text-sm text-muted">
        How often content is planned, in which time zone, and what stops it.
      </p>

      <div className="mt-6">
        <ContentTabs />
      </div>

      <AiNotice />

      {facts.blocked ? (
        <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm text-accent">
          <span className="font-semibold">
            None of the {facts.total} ABCAC facts have been confirmed yet.
          </span>{" "}
          Until staff confirm them on the ABCAC facts tab, no generated article may state an ABCAC
          fee, CE-hour count, credential requirement or timeline.
        </p>
      ) : null}

      <section className="mb-9">
        <h2 className="mb-3 text-lg font-bold">Engine</h2>
        <ContentSettingsForm
          timezone={settings.timezone}
          initial={{
            paused: settings.paused,
            autoPublish: settings.autoPublish,
            minTopicGapDays: settings.minTopicGapDays,
            planningHorizonDays: settings.planningHorizonDays,
            alertEmail: settings.alertEmail ?? "",
            imageStyleGuide: settings.imageStyleGuide ?? "",
          }}
        />
      </section>

      <section>
        <h2 className="mb-1 text-lg font-bold">Cadence</h2>
        <p className="mb-3 text-sm text-muted">
          When each platform publishes. Times are wall-clock in {settings.timezone}. Changing a
          cadence affects slots the planner creates from now on; items already on the calendar keep
          their dates.
        </p>
        <CadenceForm rows={rows} />
      </section>
    </div>
  );
}
