// ABCAC — the facts table. Every ABCAC number a generated article may state
// has to be a confirmed row here, and nothing else.

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isMissingTable } from "@/lib/content/db-state";
import { AiNotice } from "../ai-notice";
import { ContentTabs } from "../content-tabs";
import { NotSetUpNotice } from "../not-set-up";
import { FactsTable, type FactRow } from "./facts-table";

export const dynamic = "force-dynamic";

export default async function AdminContentFacts() {
  const sb = createSupabaseServerClient();

  const { data, error } = await sb
    .from("abcac_facts")
    .select("key, value, fact_type, label, source_url, notes, verified")
    .order("fact_type")
    .order("key");

  const rows = (data as FactRow[] | null) ?? [];

  return (
    <div className="px-5 py-8 sm:px-8">
      <h1 className="text-2xl font-bold">ABCAC facts</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Fees, CE hours, credential requirements and timelines. A generated article may state one of
        these only by quoting a <span className="font-semibold">confirmed</span> row — it can never
        supply an ABCAC number of its own, and the database refuses to approve a draft that cites a
        fact which is not here.
      </p>

      <div className="mt-6">
        <ContentTabs />
      </div>

      <AiNotice />

      <div className="mb-6 rounded-xl border border-line bg-bg/60 px-4 py-3 text-sm text-ink/80">
        <p className="font-semibold">Please check each value against what ABCAC publishes today.</p>
        <p className="mt-1">
          These were transcribed from the current site when the engine was built, which is not the
          same as being verified — some were last reviewed when the marketing site was written.
          Confirming a row is you taking responsibility for that number appearing in public.
          Correcting a value clears its confirmation automatically.
        </p>
      </div>

      {error ? (
        isMissingTable(error.message) ? (
          <NotSetUpNotice surface="The ABCAC facts table" />
        ) : (
          <p className="mb-6 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm font-semibold text-accent">
            Could not load facts: {error.message}
          </p>
        )
      ) : null}

      <FactsTable rows={rows} />
    </div>
  );
}
