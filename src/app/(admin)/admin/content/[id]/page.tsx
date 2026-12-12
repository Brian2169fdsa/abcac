// ABCAC — one content item: what it is, when it goes out, and the controls to
// move or skip it. No draft body yet — writing is Chunk 3.

import Link from "next/link";
import { notFound } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getContentSettings } from "@/lib/content/settings";
import {
  platformLabel,
  toLocalInputValue,
  zonedDateTime,
  zoneAbbreviation,
} from "@/lib/content/display";
import { ContentStatusBadge, PlatformBadge, PromoBadge } from "../badges";
import { ItemControls } from "./item-controls";

export const dynamic = "force-dynamic";

interface ItemRow {
  id: string;
  platform: string;
  status: string;
  topic: string | null;
  category: string | null;
  title: string | null;
  body: string | null;
  slug: string | null;
  excerpt: string | null;
  tags: string[] | null;
  scheduled_at: string;
  planned_slot: string | null;
  published_at: string | null;
  parent_item_id: string | null;
  external_url: string | null;
  error: string | null;
  skip_reason: string | null;
  requires_source: boolean | null;
  sources: unknown;
  fact_keys: string[] | null;
  accuracy_checked_at: string | null;
  accuracy_flags: string[] | null;
  created_at: string | null;
}

interface ParentRef {
  id: string;
  title: string | null;
  topic: string | null;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap gap-2 border-b border-line/60 py-2 last:border-0">
      <dt className="w-44 shrink-0 text-xs font-semibold uppercase tracking-wide text-muted">
        {label}
      </dt>
      <dd className="min-w-0 flex-1 text-sm text-ink/90">{children}</dd>
    </div>
  );
}

export default async function AdminContentItem({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const sb = createSupabaseServerClient();
  const settings = await getContentSettings(sb);
  const tz = settings.timezone;

  const { data } = await sb
    .from("content_items")
    .select(
      "id, platform, status, topic, category, title, body, slug, excerpt, tags, scheduled_at, planned_slot, published_at, parent_item_id, external_url, error, skip_reason, requires_source, sources, fact_keys, accuracy_checked_at, accuracy_flags, created_at",
    )
    .eq("id", id)
    .maybeSingle();

  const item = data as ItemRow | null;
  // An unknown id and an id RLS hides are indistinguishable here, and both
  // should read as "not found" rather than hinting the row exists.
  if (!item) notFound();

  // The article this post promotes, if any.
  let parent: ParentRef | null = null;
  if (item.parent_item_id) {
    const { data: parentData } = await sb
      .from("content_items")
      .select("id, title, topic")
      .eq("id", item.parent_item_id)
      .maybeSingle();
    parent = (parentData as ParentRef | null) ?? null;
  }

  // Posts promoting this article, if it is one.
  const { data: promoData } = await sb
    .from("content_items")
    .select("id, platform, scheduled_at, status")
    .eq("parent_item_id", item.id)
    .order("scheduled_at");
  const promos =
    (promoData as { id: string; platform: string; scheduled_at: string; status: string }[] | null) ??
    [];

  const flags = item.accuracy_flags ?? [];
  const zoneLabel = `${zoneAbbreviation(tz)} (${tz})`;

  return (
    <div className="px-5 py-8 sm:px-8">
      <Link
        href="/admin/content"
        className="text-sm font-semibold text-brand hover:underline"
      >
        ← Content calendar
      </Link>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <PlatformBadge platform={item.platform} />
        <ContentStatusBadge status={item.status} />
        {item.parent_item_id ? <PromoBadge /> : null}
      </div>

      <h1 className="mt-2 text-2xl font-bold">
        {item.title ?? item.topic ?? <span className="text-muted">No topic assigned</span>}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {platformLabel(item.platform)} · {zonedDateTime(item.scheduled_at, tz)} ({zoneAbbreviation(tz)})
      </p>

      {item.status === "failed" && item.error ? (
        <p className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
          Last attempt failed: {item.error}
        </p>
      ) : null}

      {flags.length > 0 ? (
        <div className="mt-5 rounded-xl border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm">
          <p className="font-semibold text-accent">
            The accuracy check flagged this draft, so it cannot be approved:
          </p>
          <ul className="mt-1 list-inside list-disc text-accent/90">
            {flags.map((flag) => (
              <li key={flag}>{flag}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-7 grid gap-7 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section>
          <h2 className="mb-2 text-lg font-bold">Details</h2>
          <dl className="rounded-xl border border-line bg-surface px-4 py-2">
            <Row label="Topic">
              {item.topic ?? <span className="text-muted">Not assigned</span>}
            </Row>
            <Row label="Category">
              {item.category ?? <span className="text-muted">—</span>}
            </Row>
            <Row label="Scheduled">{zonedDateTime(item.scheduled_at, tz)}</Row>
            <Row label="Original slot">
              {item.planned_slot ? (
                <>
                  {zonedDateTime(item.planned_slot, tz)}
                  {item.planned_slot !== item.scheduled_at ? (
                    <span className="ml-2 text-xs text-muted">
                      (rescheduled — the planner will not refill this slot)
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted">Added by hand</span>
              )}
            </Row>
            {item.status === "skipped" ? (
              <Row label="Skip reason">
                {item.skip_reason ?? <span className="text-muted">—</span>}
              </Row>
            ) : null}
            {item.published_at ? (
              <Row label="Published">{zonedDateTime(item.published_at, tz)}</Row>
            ) : null}
            {item.external_url ? (
              <Row label="Live post">
                <a
                  href={item.external_url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-brand hover:underline"
                >
                  {item.external_url}
                </a>
              </Row>
            ) : null}
            {parent ? (
              <Row label="Promotes">
                <Link
                  href={`/admin/content/${parent.id}`}
                  className="font-semibold text-brand hover:underline"
                >
                  {parent.title ?? parent.topic ?? "Blog article"}
                </Link>
              </Row>
            ) : null}
            {promos.length > 0 ? (
              <Row label="Promoted by">
                <ul className="space-y-1">
                  {promos.map((p) => (
                    <li key={p.id}>
                      <Link
                        href={`/admin/content/${p.id}`}
                        className="font-semibold text-brand hover:underline"
                      >
                        {platformLabel(p.platform)}
                      </Link>{" "}
                      <span className="text-xs text-muted">
                        {zonedDateTime(p.scheduled_at, tz)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Row>
            ) : null}
            <Row label="Created">{zonedDateTime(item.created_at, tz)}</Row>
          </dl>

          <h2 className="mb-2 mt-7 text-lg font-bold">Draft</h2>
          {item.body ? (
            <article className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-4 text-sm leading-relaxed text-ink/90">
              {item.body}
            </article>
          ) : (
            <p className="rounded-xl border border-line bg-surface p-4 text-sm text-muted">
              Nothing written yet. Drafting is not part of this release — the writer arrives in a
              later chunk, and until then items sit on the calendar as plans.
            </p>
          )}

          <h2 className="mb-2 mt-7 text-lg font-bold">Accuracy</h2>
          <dl className="rounded-xl border border-line bg-surface px-4 py-2">
            <Row label="Checked">
              {item.accuracy_checked_at ? (
                zonedDateTime(item.accuracy_checked_at, tz)
              ) : (
                <span className="text-muted">Not yet checked</span>
              )}
            </Row>
            <Row label="ABCAC facts used">
              {item.fact_keys && item.fact_keys.length > 0 ? (
                <ul className="space-y-0.5">
                  {item.fact_keys.map((key) => (
                    <li key={key} className="font-mono text-xs">
                      {key}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-muted">None</span>
              )}
            </Row>
            <Row label="Needs a public source">
              {item.requires_source ? "Yes — clinical or legal advice" : "No"}
            </Row>
            <Row label="Sources">
              {Array.isArray(item.sources) && item.sources.length > 0 ? (
                <ul className="space-y-0.5">
                  {(item.sources as { url?: string; title?: string }[]).map((s, i) => (
                    <li key={s.url ?? i}>
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-brand hover:underline"
                      >
                        {s.title ?? s.url}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-muted">None cited</span>
              )}
            </Row>
          </dl>
        </section>

        <aside>
          <h2 className="mb-2 text-lg font-bold">Actions</h2>
          <div className="rounded-xl border border-line bg-surface p-4">
            <ItemControls
              itemId={item.id}
              initialLocalDateTime={toLocalInputValue(item.scheduled_at, tz)}
              zoneLabel={zoneLabel}
              status={item.status}
              canEdit
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
