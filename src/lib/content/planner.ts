// ABCAC — the planner: attaches topics and promotion links to calendar slots.
//
// Pure and synchronous. The database side lives in plan-runner.ts; everything
// decided here is decided from its arguments, so the rules below are directly
// unit-testable.
//
// Rules implemented:
//   1. Each blog article gets ONE Facebook and ONE LinkedIn post promoting it,
//      on publish day or the day after. Those promos carry the article's topic.
//   2. Every remaining Facebook / LinkedIn slot is standalone and gets its own
//      topic.
//   3. No two items share a topic inside the no-repeat window, measured in
//      either direction from the slot. Promos are exempt: a promo exists in
//      order to repeat its article's topic.
//   4. When no topic is eligible, the slot is still created with topic = null
//      rather than being dropped. A visible hole staff can fill beats a
//      calendar that quietly skips a publishing date.

import { DAY_MS } from "./zoned-time";
import type {
  PlanOutcome,
  PlannedItem,
  Platform,
  Slot,
  TopicCandidate,
  TopicUsage,
} from "./types";
import { PROMO_PLATFORMS } from "./types";

export interface PlanInput {
  slots: Slot[];
  topics: TopicCandidate[];
  /** Topic uses already on the books — existing items and published articles. */
  usage: TopicUsage[];
  /** Days a topic must stay off the calendar either side of a use. */
  minTopicGapDays: number;
}

const key = (topic: string) => topic.trim().toLowerCase();

/**
 * Tracks when each topic has been used so the no-repeat window can be checked
 * against both the pre-existing calendar and the assignments made this run.
 */
class UsageLedger {
  private readonly byTopic = new Map<string, number[]>();

  constructor(seed: TopicUsage[]) {
    for (const entry of seed) {
      if (!entry.topic) continue;
      this.record(entry.topic, entry.at);
    }
  }

  record(topic: string, at: Date) {
    const k = key(topic);
    const list = this.byTopic.get(k);
    if (list) list.push(at.getTime());
    else this.byTopic.set(k, [at.getTime()]);
  }

  /** Milliseconds to the nearest use of `topic`, or Infinity if never used. */
  distanceTo(topic: string, at: Date): number {
    const list = this.byTopic.get(key(topic));
    if (!list || list.length === 0) return Number.POSITIVE_INFINITY;
    const t = at.getTime();
    let nearest = Number.POSITIVE_INFINITY;
    for (const used of list) {
      const gap = Math.abs(t - used);
      if (gap < nearest) nearest = gap;
    }
    return nearest;
  }

  /** Age of the most recent use at or before `at`; Infinity if never used. */
  stalenessAt(topic: string, at: Date): number {
    const list = this.byTopic.get(key(topic));
    if (!list || list.length === 0) return Number.POSITIVE_INFINITY;
    const t = at.getTime();
    let mostRecent = Number.NEGATIVE_INFINITY;
    for (const used of list) {
      if (used <= t && used > mostRecent) mostRecent = used;
    }
    return mostRecent === Number.NEGATIVE_INFINITY ? Number.POSITIVE_INFINITY : t - mostRecent;
  }
}

/**
 * Pick the best topic for a slot: the stalest eligible one, so the pool rotates
 * instead of favouring whatever sorts first. Ties go to the lower priority
 * number, then alphabetically, so a run is deterministic.
 */
function chooseTopic(
  topics: TopicCandidate[],
  ledger: UsageLedger,
  at: Date,
  gapMs: number,
): TopicCandidate | null {
  let best: TopicCandidate | null = null;
  let bestStaleness = Number.NEGATIVE_INFINITY;

  for (const candidate of topics) {
    if (ledger.distanceTo(candidate.topic, at) < gapMs) continue;
    const staleness = ledger.stalenessAt(candidate.topic, at);
    if (
      staleness > bestStaleness ||
      (staleness === bestStaleness &&
        best !== null &&
        (candidate.priority < best.priority ||
          (candidate.priority === best.priority &&
            candidate.topic.localeCompare(best.topic) < 0)))
    ) {
      best = candidate;
      bestStaleness = staleness;
    }
  }

  return best;
}

/**
 * Choose the promo slot for a blog article on one platform: the earliest slot
 * on the article's own local date or the next one, not already spoken for.
 * Returns null when the cadence puts no such slot in that two-day window — the
 * article then simply has no promo on that platform rather than one landing a
 * week later, where it would no longer be promoting anything timely.
 */
function findPromoSlot(
  blogSlot: Slot,
  candidates: Slot[],
  taken: Set<number>,
  nextLocalDate: string,
): Slot | null {
  for (const slot of candidates) {
    if (taken.has(slot.scheduledAt.getTime())) continue;
    if (slot.localDate !== blogSlot.localDate && slot.localDate !== nextLocalDate) continue;
    // Never promote an article before it exists.
    if (slot.scheduledAt.getTime() < blogSlot.scheduledAt.getTime()) continue;
    return slot;
  }
  return null;
}

/** The civil date one day after a "YYYY-MM-DD" string. */
function dayAfter(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + DAY_MS);
  return [
    next.getUTCFullYear(),
    String(next.getUTCMonth() + 1).padStart(2, "0"),
    String(next.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function planContent(input: PlanInput): PlanOutcome {
  const { slots, topics, usage, minTopicGapDays } = input;
  const gapMs = Math.max(0, minTopicGapDays) * DAY_MS;
  const activeTopics = [...topics].sort(
    (a, b) => a.priority - b.priority || a.topic.localeCompare(b.topic),
  );
  const ledger = new UsageLedger(usage);

  const ordered = [...slots].sort(
    (a, b) =>
      a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
      a.platform.localeCompare(b.platform),
  );

  const blogSlots = ordered.filter((s) => s.platform === "blog");
  const promoCandidates = new Map<Platform, Slot[]>(
    PROMO_PLATFORMS.map((p) => [p, ordered.filter((s) => s.platform === p)]),
  );

  // ── Pass 1: reserve a promo slot per blog article, per promo platform ──
  // `promoFor` maps a social slot instant to the blog slot it will promote.
  const promoFor = new Map<number, Slot>();
  const reserved = new Set<number>();
  let blogsWithoutPromo = 0;

  for (const blogSlot of blogSlots) {
    const next = dayAfter(blogSlot.localDate);
    let gotOne = false;
    for (const platform of PROMO_PLATFORMS) {
      const chosen = findPromoSlot(
        blogSlot,
        promoCandidates.get(platform) ?? [],
        reserved,
        next,
      );
      if (!chosen) continue;
      reserved.add(chosen.scheduledAt.getTime());
      promoFor.set(chosen.scheduledAt.getTime(), blogSlot);
      gotOne = true;
    }
    if (!gotOne) blogsWithoutPromo += 1;
  }

  // ── Pass 2: walk the calendar in order, assigning topics ──
  // Blog articles and standalone posts draw from the pool; promos inherit from
  // their parent, which is always earlier in this same ordering (or equal, when
  // a LinkedIn slot shares the article's publish time), so the parent's topic
  // is already decided by the time we reach the promo.
  const topicByBlogSlot = new Map<number, { topic: string | null; topicId: string | null; category: string | null }>();
  const items: PlannedItem[] = [];
  let unassigned = 0;

  for (const slot of ordered) {
    const instant = slot.scheduledAt.getTime();
    const parent = promoFor.get(instant);

    if (parent) {
      // A promo: inherit the article's subject, exempt from the no-repeat rule
      // and contributing no usage of its own.
      const inherited = topicByBlogSlot.get(parent.scheduledAt.getTime()) ?? {
        topic: null,
        topicId: null,
        category: null,
      };
      items.push({
        platform: slot.platform,
        scheduledAt: slot.scheduledAt,
        plannedSlot: slot.scheduledAt,
        localDate: slot.localDate,
        topic: inherited.topic,
        topicId: inherited.topicId,
        category: inherited.category,
        promoOf: parent.scheduledAt,
      });
      continue;
    }

    const chosen = chooseTopic(activeTopics, ledger, slot.scheduledAt, gapMs);
    if (chosen) {
      ledger.record(chosen.topic, slot.scheduledAt);
    } else {
      unassigned += 1;
    }

    const assignment = {
      topic: chosen?.topic ?? null,
      topicId: chosen?.id ?? null,
      category: chosen?.category ?? null,
    };
    if (slot.platform === "blog") topicByBlogSlot.set(instant, assignment);

    items.push({
      platform: slot.platform,
      scheduledAt: slot.scheduledAt,
      plannedSlot: slot.scheduledAt,
      localDate: slot.localDate,
      ...assignment,
      promoOf: null,
    });
  }

  return { items, unassigned, blogsWithoutPromo };
}
