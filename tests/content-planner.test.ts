import { describe, it, expect } from "vitest";
import { DEFAULT_CADENCE, generateSlots } from "@/lib/content/cadence";
import { planContent } from "@/lib/content/planner";
import { DAY_MS } from "@/lib/content/zoned-time";
import type { PlannedItem, TopicCandidate } from "@/lib/content/types";

const TZ = "America/Phoenix";
const NOW = new Date("2026-12-12T20:00:00Z");

const slots90 = generateSlots(DEFAULT_CADENCE, { from: NOW, horizonDays: 90, timeZone: TZ });

function topics(count: number, priority = 50): TopicCandidate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `t-${i + 1}`,
    topic: `Topic ${String(i + 1).padStart(2, "0")}`,
    category: "Exams & Testing",
    priority,
  }));
}

const plan = (topicCount: number, gap = 30) =>
  planContent({ slots: slots90, topics: topics(topicCount), usage: [], minTopicGapDays: gap });

/** One day after a "YYYY-MM-DD" string. */
function nextDay(localDate: string) {
  const [y, m, d] = localDate.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d) + DAY_MS);
  return next.toISOString().slice(0, 10);
}

describe("planContent — coverage", () => {
  it("creates exactly one item per slot, and never drops a publishing date", () => {
    const { items } = plan(45);
    expect(items).toHaveLength(slots90.length);
    const keys = new Set(items.map((i) => `${i.platform}|${i.plannedSlot.toISOString()}`));
    expect(keys.size).toBe(slots90.length);
  });

  it("uses each slot's own instant as its planned_slot idempotency key", () => {
    const { items } = plan(45);
    for (const item of items) {
      expect(item.plannedSlot.getTime()).toBe(item.scheduledAt.getTime());
    }
  });
});

describe("planContent — blog promotion", () => {
  const { items } = plan(45);
  const blogs = items.filter((i) => i.platform === "blog");
  const promos = items.filter((i) => i.promoOf !== null);

  const promosOf = (blog: PlannedItem) =>
    promos.filter((p) => p.promoOf?.getTime() === blog.plannedSlot.getTime());

  it("gives every blog article one Facebook and one LinkedIn promo", () => {
    expect(blogs.length).toBeGreaterThanOrEqual(12);
    for (const blog of blogs) {
      const mine = promosOf(blog);
      const platforms = mine.map((p) => p.platform).sort();
      expect(platforms).toEqual(["facebook", "linkedin_post"]);
    }
  });

  it("places each promo on the article's publish day or the day after", () => {
    for (const promo of promos) {
      const blog = blogs.find((b) => b.plannedSlot.getTime() === promo.promoOf?.getTime());
      expect(blog).toBeDefined();
      expect([blog!.localDate, nextDay(blog!.localDate)]).toContain(promo.localDate);
    }
  });

  it("never schedules a promo before the article it promotes", () => {
    for (const promo of promos) {
      const blog = blogs.find((b) => b.plannedSlot.getTime() === promo.promoOf?.getTime());
      expect(promo.scheduledAt.getTime()).toBeGreaterThanOrEqual(blog!.scheduledAt.getTime());
    }
  });

  it("makes a promo carry its article's topic and category", () => {
    for (const promo of promos) {
      const blog = blogs.find((b) => b.plannedSlot.getTime() === promo.promoOf?.getTime());
      expect(promo.topic).toBe(blog!.topic);
      expect(promo.category).toBe(blog!.category);
      expect(promo.topicId).toBe(blog!.topicId);
    }
  });

  it("never reuses one social slot for two articles", () => {
    const used = promos.map((p) => `${p.platform}|${p.plannedSlot.toISOString()}`);
    expect(new Set(used).size).toBe(used.length);
  });

  it("leaves the remaining social slots standalone", () => {
    const standaloneSocial = items.filter(
      (i) => (i.platform === "facebook" || i.platform === "linkedin_post") && i.promoOf === null,
    );
    expect(standaloneSocial.length).toBeGreaterThan(0);
    // With blog on Tuesday, Wednesday's Facebook and Tuesday's LinkedIn become
    // promos, leaving Mon/Fri and Thu/Sat standalone.
    expect(standaloneSocial.length).toBe(
      items.filter((i) => i.platform === "facebook" || i.platform === "linkedin_post").length -
        promos.length,
    );
  });

  it("never marks a blog or LinkedIn article as a promo of something", () => {
    for (const item of items) {
      if (item.platform === "blog" || item.platform === "linkedin_article") {
        expect(item.promoOf).toBeNull();
      }
    }
  });
});

describe("planContent — the 30-day no-repeat rule", () => {
  it("keeps every pair of same-topic standalone items at least 30 days apart", () => {
    const { items, unassigned } = plan(45);
    expect(unassigned).toBe(0);

    const standalone = items.filter((i) => i.promoOf === null && i.topic);
    const byTopic = new Map<string, number[]>();
    for (const item of standalone) {
      const list = byTopic.get(item.topic!) ?? [];
      list.push(item.scheduledAt.getTime());
      byTopic.set(item.topic!, list);
    }

    for (const [topic, times] of byTopic) {
      const sorted = [...times].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(
          sorted[i] - sorted[i - 1],
          `topic "${topic}" repeats too soon`,
        ).toBeGreaterThanOrEqual(30 * DAY_MS);
      }
    }
  });

  it("respects usage already on the books, in both directions", () => {
    const pool = topics(45);
    // "Topic 01" was used three days before the window opens, and another is
    // already booked three days after it — neither may be picked near those.
    const usage = [
      { topic: "Topic 01", at: new Date(NOW.getTime() - 3 * DAY_MS) },
      { topic: "Topic 02", at: new Date(NOW.getTime() + 3 * DAY_MS) },
    ];
    const { items } = planContent({ slots: slots90, topics: pool, usage, minTopicGapDays: 30 });

    for (const item of items.filter((i) => i.promoOf === null && i.topic)) {
      for (const used of usage) {
        if (item.topic !== used.topic) continue;
        expect(Math.abs(item.scheduledAt.getTime() - used.at.getTime())).toBeGreaterThanOrEqual(
          30 * DAY_MS,
        );
      }
    }
  });

  it("exempts promos from the rule, since a promo exists to repeat its article", () => {
    const { items } = plan(45);
    const promos = items.filter((i) => i.promoOf !== null && i.topic);
    expect(promos.length).toBeGreaterThan(0);
    for (const promo of promos) {
      const parent = items.find(
        (i) => i.platform === "blog" && i.plannedSlot.getTime() === promo.promoOf!.getTime(),
      );
      // Same topic, within a day — allowed only because it is a promo.
      expect(promo.topic).toBe(parent!.topic);
      expect(promo.scheduledAt.getTime() - parent!.scheduledAt.getTime()).toBeLessThan(2 * DAY_MS);
    }
  });

  it("leaves a slot topicless rather than repeating when the pool is too small", () => {
    // Three topics cannot cover 90 days at a 30-day gap: the calendar must
    // still be complete, with the shortfall visible instead of papered over.
    const { items, unassigned } = plan(3);
    expect(items).toHaveLength(slots90.length);
    expect(unassigned).toBeGreaterThan(0);
    // `unassigned` counts slots the chooser could not fill. A promo of a
    // topicless article is also topicless, but it was never a failed choice —
    // it inherited. So the null-topic rows are the unassigned ones plus those
    // inherited nulls, and only the former are counted.
    expect(items.filter((i) => i.topic === null && i.promoOf === null).length).toBe(unassigned);
    expect(items.filter((i) => i.topic === null).length).toBeGreaterThanOrEqual(unassigned);

    // Whatever it did assign still obeys the rule.
    const standalone = items.filter((i) => i.promoOf === null && i.topic);
    const byTopic = new Map<string, number[]>();
    for (const item of standalone) {
      byTopic.set(item.topic!, [...(byTopic.get(item.topic!) ?? []), item.scheduledAt.getTime()]);
    }
    for (const times of byTopic.values()) {
      const sorted = [...times].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(30 * DAY_MS);
      }
    }
  });

  it("fills everything when the gap is relaxed to zero", () => {
    const { unassigned } = plan(1, 0);
    expect(unassigned).toBe(0);
  });
});

describe("planContent — determinism and rotation", () => {
  it("produces the same plan twice for the same inputs", () => {
    const a = plan(45);
    const b = plan(45);
    expect(a.items.map((i) => `${i.platform}|${i.plannedSlot.toISOString()}|${i.topic}`)).toEqual(
      b.items.map((i) => `${i.platform}|${i.plannedSlot.toISOString()}|${i.topic}`),
    );
  });

  it("spreads the pool instead of leaning on a handful of topics", () => {
    const { items } = plan(45);
    const used = new Set(items.filter((i) => i.promoOf === null).map((i) => i.topic));
    // ~23 distinct subjects are needed per 30 days at this cadence, so a
    // 90-day plan should touch most of a 45-topic pool.
    expect(used.size).toBeGreaterThanOrEqual(30);
  });

  it("prefers a lower priority number when topics are equally stale", () => {
    const pool: TopicCandidate[] = [
      { id: "low", topic: "Zebra topic", category: null, priority: 1 },
      { id: "high", topic: "Aardvark topic", category: null, priority: 90 },
    ];
    const { items } = planContent({
      slots: slots90.slice(0, 1),
      topics: pool,
      usage: [],
      minTopicGapDays: 30,
    });
    expect(items[0].topicId).toBe("low");
  });
});
