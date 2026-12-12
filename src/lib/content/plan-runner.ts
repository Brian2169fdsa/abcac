// ABCAC — the planner's database side: read state, plan, insert what is missing.
//
// Idempotent by construction. Every row the planner creates carries the
// `planned_slot` it was created for, and a partial unique index on
// (platform, planned_slot) makes a second run a no-op rather than a duplicate.
// Because `planned_slot` is immutable (trigger in migration 070) while
// `scheduled_at` is not, a slot staff have rescheduled or skipped also stays
// claimed — the planner will not quietly refill the date they moved an item off.
//
// Nothing here writes, illustrates or publishes: every row lands as 'planned'.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getPostSummaries } from "@/lib/blog";
import { generateSlots } from "./cadence";
import { planContent } from "./planner";
import { getCadence, getContentSettings } from "./settings";
import { DAY_MS } from "./zoned-time";
import { PLATFORMS } from "./types";
import type { Platform, TopicCandidate, TopicUsage } from "./types";

export interface PlanRunOptions {
  /** Treated as "now". Injected by tests; defaults to the real clock. */
  now?: Date;
  /** Overrides content_settings.planning_horizon_days for a one-off run. */
  horizonDays?: number;
  /** The admin who triggered the run, recorded on each new row. */
  createdBy?: string | null;
  /**
   * Topic uses from the pre-engine, file-based blog. Defaults to the categories
   * of the articles already on /blog, so the no-repeat window also respects
   * what has actually been published. Overridable for tests.
   */
  legacyUsage?: TopicUsage[];
  /** Plan without inserting, to preview a cadence change. */
  dryRun?: boolean;
}

export interface PlatformTally {
  slots: number;
  created: number;
  existing: number;
}

export interface PlanRunResult {
  timezone: string;
  horizonDays: number;
  rangeStart: string;
  rangeEnd: string;
  /** True when the engine is paused; planning still runs, nothing publishes. */
  paused: boolean;
  slots: number;
  created: number;
  existing: number;
  promosCreated: number;
  /** Slots the no-repeat rule could not find a topic for; staff must fill them. */
  unassignedTopics: number;
  /** Blog articles for which the cadence offered no same-day/next-day promo. */
  blogsWithoutPromo: number;
  topicPoolSize: number;
  byPlatform: Record<Platform, PlatformTally>;
  dryRun: boolean;
}

const slotKey = (platform: string, slot: Date | string) =>
  `${platform}|${typeof slot === "string" ? new Date(slot).toISOString() : slot.toISOString()}`;

const emptyTally = (): Record<Platform, PlatformTally> =>
  Object.fromEntries(
    PLATFORMS.map((p) => [p, { slots: 0, created: 0, existing: 0 }]),
  ) as Record<Platform, PlatformTally>;

/** Topic uses implied by the articles already published on /blog. */
function usageFromExistingBlog(): TopicUsage[] {
  try {
    return getPostSummaries()
      .filter((post) => post.category && post.date)
      .map((post) => ({ topic: post.category, at: new Date(post.date) }))
      .filter((entry) => !Number.isNaN(entry.at.getTime()));
  } catch {
    // The file-based blog is not essential to planning; never fail a run on it.
    return [];
  }
}

interface ExistingRow {
  id: string;
  platform: string;
  planned_slot: string;
}

interface UsageRow {
  topic: string | null;
  scheduled_at: string;
}

interface TopicRow {
  id: string;
  topic: string;
  category: string | null;
  priority: number | null;
}

/**
 * Fill the calendar for the configured horizon and return what changed.
 * `sb` must be a client that can write content_items — the service-role client
 * for a cron run, or an admin's RLS-bound client from the console.
 */
export async function runContentPlanner(
  sb: SupabaseClient,
  options: PlanRunOptions = {},
): Promise<PlanRunResult> {
  const now = options.now ?? new Date();
  const settings = await getContentSettings(sb);
  const cadence = await getCadence(sb);
  const horizonDays = options.horizonDays ?? settings.planningHorizonDays;
  const dryRun = options.dryRun ?? false;

  const slots = generateSlots(cadence, {
    from: now,
    horizonDays,
    timeZone: settings.timezone,
  });

  const byPlatform = emptyTally();
  for (const slot of slots) byPlatform[slot.platform].slots += 1;

  const rangeStart = now;
  const rangeEnd = new Date(
    slots.length > 0
      ? slots[slots.length - 1].scheduledAt.getTime()
      : now.getTime() + horizonDays * DAY_MS,
  );

  const base: PlanRunResult = {
    timezone: settings.timezone,
    horizonDays,
    rangeStart: rangeStart.toISOString(),
    rangeEnd: rangeEnd.toISOString(),
    paused: settings.paused,
    slots: slots.length,
    created: 0,
    existing: 0,
    promosCreated: 0,
    unassignedTopics: 0,
    blogsWithoutPromo: 0,
    topicPoolSize: 0,
    byPlatform,
    dryRun,
  };

  if (slots.length === 0) return base;

  // ── Which slots are already claimed, and by which row ──
  const { data: existingData, error: existingError } = await sb
    .from("content_items")
    .select("id, platform, planned_slot")
    .not("planned_slot", "is", null)
    .gte("planned_slot", rangeStart.toISOString())
    .lte("planned_slot", rangeEnd.toISOString());
  if (existingError) throw new Error(`content planner: reading existing items failed: ${existingError.message}`);

  const claimed = new Map<string, string>();
  for (const row of (existingData as ExistingRow[] | null) ?? []) {
    claimed.set(slotKey(row.platform, row.planned_slot), row.id);
  }

  // ── Topic uses already on the books, widened by the no-repeat window ──
  const gapMs = Math.max(0, settings.minTopicGapDays) * DAY_MS;
  const { data: usageData, error: usageError } = await sb
    .from("content_items")
    .select("topic, scheduled_at")
    .is("parent_item_id", null)
    .neq("status", "skipped")
    .not("topic", "is", null)
    .gte("scheduled_at", new Date(rangeStart.getTime() - gapMs).toISOString())
    .lte("scheduled_at", new Date(rangeEnd.getTime() + gapMs).toISOString());
  if (usageError) throw new Error(`content planner: reading topic usage failed: ${usageError.message}`);

  const usage: TopicUsage[] = [
    ...((usageData as UsageRow[] | null) ?? [])
      .filter((row): row is UsageRow & { topic: string } => Boolean(row.topic))
      .map((row) => ({ topic: row.topic, at: new Date(row.scheduled_at) })),
    ...(options.legacyUsage ?? usageFromExistingBlog()),
  ];

  // ── The topic pool ──
  const { data: topicData, error: topicError } = await sb
    .from("content_topics")
    .select("id, topic, category, priority")
    .eq("active", true);
  if (topicError) throw new Error(`content planner: reading topics failed: ${topicError.message}`);

  const topics: TopicCandidate[] = ((topicData as TopicRow[] | null) ?? []).map((row) => ({
    id: row.id,
    topic: row.topic,
    category: row.category,
    priority: row.priority ?? 100,
  }));
  base.topicPoolSize = topics.length;

  // ── Plan ──
  const outcome = planContent({
    slots,
    topics,
    usage,
    minTopicGapDays: settings.minTopicGapDays,
  });
  base.unassignedTopics = outcome.unassigned;
  base.blogsWithoutPromo = outcome.blogsWithoutPromo;

  for (const item of outcome.items) {
    if (claimed.has(slotKey(item.platform, item.plannedSlot))) {
      base.existing += 1;
      byPlatform[item.platform].existing += 1;
    }
  }

  if (dryRun) return base;

  const rowFor = (item: (typeof outcome.items)[number], parentId: string | null) => ({
    platform: item.platform,
    topic: item.topic,
    topic_id: item.topicId,
    category: item.category,
    scheduled_at: item.scheduledAt.toISOString(),
    planned_slot: item.plannedSlot.toISOString(),
    status: "planned" as const,
    parent_item_id: parentId,
    created_by: options.createdBy ?? null,
  });

  // ── Pass 1: standalone items and blog articles ──
  // Inserted first so a promo can point at a real parent id.
  const parentRows = outcome.items
    .filter((item) => item.promoOf === null)
    .filter((item) => !claimed.has(slotKey(item.platform, item.plannedSlot)))
    .map((item) => rowFor(item, null));

  if (parentRows.length > 0) {
    const { data, error } = await sb
      .from("content_items")
      .insert(parentRows)
      .select("id, platform, planned_slot");
    if (error) throw new Error(`content planner: inserting planned items failed: ${error.message}`);
    for (const row of (data as ExistingRow[] | null) ?? []) {
      claimed.set(slotKey(row.platform, row.planned_slot), row.id);
    }
    base.created += parentRows.length;
    for (const row of parentRows) byPlatform[row.platform].created += 1;
  }

  // ── Pass 2: promos, now that every blog article has an id ──
  const promoRows: ReturnType<typeof rowFor>[] = [];
  for (const item of outcome.items) {
    if (item.promoOf === null) continue;
    if (claimed.has(slotKey(item.platform, item.plannedSlot))) continue;
    const parentId = claimed.get(slotKey("blog", item.promoOf));
    // No parent id means the blog slot was neither pre-existing nor inserted
    // (e.g. its insert was rejected). Skip rather than orphan the promo: the
    // next run picks it up once the article exists.
    if (!parentId) continue;
    promoRows.push(rowFor(item, parentId));
  }

  if (promoRows.length > 0) {
    const { error } = await sb.from("content_items").insert(promoRows);
    if (error) throw new Error(`content planner: inserting promo items failed: ${error.message}`);
    base.created += promoRows.length;
    base.promosCreated = promoRows.length;
    for (const row of promoRows) byPlatform[row.platform].created += 1;
  }

  return base;
}
