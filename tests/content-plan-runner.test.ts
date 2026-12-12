import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runContentPlanner } from "@/lib/content/plan-runner";
import { DAY_MS } from "@/lib/content/zoned-time";
import {
  makeContentStore,
  makeTopics,
  SEEDED_CADENCE,
  SEEDED_SETTINGS,
  type SeedTables,
} from "./helpers/content-store";

const NOW = new Date("2026-12-12T20:00:00Z");

function store(overrides: SeedTables = {}) {
  return makeContentStore({
    content_settings: SEEDED_SETTINGS,
    content_cadence: SEEDED_CADENCE,
    content_topics: makeTopics(45),
    content_items: [],
    ...overrides,
  });
}

const run = (s: ReturnType<typeof store>, opts = {}) =>
  runContentPlanner(s.client as unknown as SupabaseClient, {
    now: NOW,
    legacyUsage: [],
    ...opts,
  });

describe("runContentPlanner — Chunk 1 acceptance", () => {
  it("fills the next 90 days at the default cadence", async () => {
    const s = store();
    const result = await run(s);

    expect(result.horizonDays).toBe(90);
    expect(result.timezone).toBe("America/Phoenix");
    expect(result.slots).toBeGreaterThan(0);
    expect(result.created).toBe(result.slots);
    expect(result.existing).toBe(0);
    expect(result.unassignedTopics).toBe(0);

    const rows = s.rows("content_items");
    expect(rows).toHaveLength(result.slots);

    // Cadence check, straight off the stored rows.
    expect(result.byPlatform.blog.created).toBeGreaterThanOrEqual(12);
    expect(result.byPlatform.blog.created).toBeLessThanOrEqual(13);
    expect(result.byPlatform.facebook.created).toBeGreaterThanOrEqual(36);
    expect(result.byPlatform.linkedin_post.created).toBeGreaterThanOrEqual(36);
    expect(result.byPlatform.linkedin_article.created).toBeGreaterThanOrEqual(5);
    expect(result.byPlatform.linkedin_article.created).toBeLessThanOrEqual(7);
  });

  it("creates every row as 'planned', with no body, title or image", async () => {
    const s = store();
    await run(s);
    for (const row of s.rows("content_items")) {
      expect(row.status).toBe("planned");
      expect(row.title ?? null).toBeNull();
      expect(row.body ?? null).toBeNull();
      expect(row.image_id ?? null).toBeNull();
    }
  });

  it("spans a full 90 days of calendar, with no gap longer than a weekend", async () => {
    const s = store();
    await run(s);
    const times = s
      .rows("content_items")
      .map((row) => new Date(row.scheduled_at as string).getTime())
      .sort((a, b) => a - b);

    expect(times[0]).toBeGreaterThan(NOW.getTime());
    // Last item lands close to the 90-day edge.
    const span = (times[times.length - 1] - NOW.getTime()) / DAY_MS;
    expect(span).toBeGreaterThan(88);
    expect(span).toBeLessThanOrEqual(90);
    // At this cadence something publishes at least every three days.
    for (let i = 1; i < times.length; i += 1) {
      expect(times[i] - times[i - 1]).toBeLessThanOrEqual(3 * DAY_MS);
    }
  });

  it("links each blog article to one Facebook and one LinkedIn promo", async () => {
    const s = store();
    await run(s);
    const rows = s.rows("content_items");
    const blogs = rows.filter((r) => r.platform === "blog");
    const promos = rows.filter((r) => r.parent_item_id != null);

    expect(promos).toHaveLength(blogs.length * 2);
    for (const blog of blogs) {
      const mine = promos.filter((p) => p.parent_item_id === blog.id);
      expect(mine.map((p) => p.platform).sort()).toEqual(["facebook", "linkedin_post"]);
      // Promos repeat the article's subject by design.
      for (const promo of mine) expect(promo.topic).toBe(blog.topic);
    }
  });

  it("records who triggered the run on every new row", async () => {
    const s = store();
    await run(s, { createdBy: "admin-1" });
    for (const row of s.rows("content_items")) expect(row.created_by).toBe("admin-1");
  });

  it("links each item back to the topic pool entry it drew from", async () => {
    const s = store();
    await run(s);
    const poolIds = new Set(makeTopics(45).map((t) => t.id));
    for (const row of s.rows("content_items")) {
      expect(row.topic_id).not.toBeNull();
      expect(poolIds.has(row.topic_id as string)).toBe(true);
    }
  });
});

describe("runContentPlanner — idempotency", () => {
  it("creates nothing on a second run", async () => {
    const s = store();
    const first = await run(s);
    const rowsAfterFirst = s.rows("content_items").length;

    const second = await run(s);

    expect(second.slots).toBe(first.slots);
    expect(second.created).toBe(0);
    expect(second.existing).toBe(first.slots);
    expect(s.rows("content_items")).toHaveLength(rowsAfterFirst);
    // Nothing hit the unique index — the planner skipped the slots itself
    // rather than relying on the database to reject duplicates.
    expect(s.conflicts).toBe(0);
  });

  it("is still a no-op after a third run", async () => {
    const s = store();
    await run(s);
    await run(s);
    const third = await run(s);
    expect(third.created).toBe(0);
    expect(s.conflicts).toBe(0);
  });

  it("does not refill a slot staff moved an item away from", async () => {
    const first = store();
    await run(first);
    const planned = first.rows("content_items");
    const target = planned.find((r) => r.platform === "blog")!;

    // Staff reschedule that article a week later. scheduled_at moves;
    // planned_slot does not, because migration 070's trigger makes it
    // immutable. The slot therefore stays claimed and must not be refilled.
    const moved = new Date(new Date(target.scheduled_at as string).getTime() + 7 * DAY_MS);
    const reseeded = store({
      content_items: planned.map((row) =>
        row.id === target.id ? { ...row, scheduled_at: moved.toISOString() } : row,
      ),
    });

    const again = await run(reseeded);
    expect(again.created).toBe(0);
    expect(again.existing).toBe(again.slots);

    // The rescheduled article is still there, on its new date, exactly once.
    const blogAtSlot = reseeded
      .rows("content_items")
      .filter((r) => r.platform === "blog" && r.planned_slot === target.planned_slot);
    expect(blogAtSlot).toHaveLength(1);
    expect(blogAtSlot[0].scheduled_at).toBe(moved.toISOString());
  });

  it("does not revive a skipped slot", async () => {
    const s = store();
    await run(s);
    const blog = s.rows("content_items").find((r) => r.platform === "blog")!;

    // A skipped row keeps its planned_slot, so the planner leaves it alone.
    const seeded = store({
      content_items: s.rows("content_items").map((row) =>
        row.id === blog.id ? { ...row, status: "skipped", skip_reason: "staff skipped" } : row,
      ),
    });

    const result = await run(seeded);
    expect(result.created).toBe(0);
    expect(
      seeded.rows("content_items").filter((r) => r.status === "skipped"),
    ).toHaveLength(1);
  });
});

describe("runContentPlanner — options and edge cases", () => {
  it("dry run plans without writing", async () => {
    const s = store();
    const result = await run(s, { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.slots).toBeGreaterThan(0);
    expect(result.created).toBe(0);
    expect(s.rows("content_items")).toHaveLength(0);
  });

  it("honors a one-off horizon override", async () => {
    const s = store();
    const result = await run(s, { horizonDays: 14 });
    expect(result.horizonDays).toBe(14);
    expect(result.byPlatform.blog.created).toBe(2);
  });

  it("falls back to the spec defaults when the settings row is missing", async () => {
    const s = store({ content_settings: [], content_cadence: [] });
    const result = await run(s);
    expect(result.timezone).toBe("America/Phoenix");
    expect(result.horizonDays).toBe(90);
    expect(result.byPlatform.blog.created).toBeGreaterThanOrEqual(12);
  });

  it("reports the pause state but still plans the calendar", async () => {
    const s = store({
      content_settings: [{ ...SEEDED_SETTINGS[0], paused: true }],
    });
    const result = await run(s);
    expect(result.paused).toBe(true);
    // Planning a calendar publishes nothing; the pause switch gates generation
    // and publishing (Chunk 8), not laying out dates.
    expect(result.created).toBeGreaterThan(0);
  });

  it("creates the calendar even with an empty topic pool, flagging the shortfall", async () => {
    const s = store({ content_topics: [] });
    const result = await run(s);
    expect(result.topicPoolSize).toBe(0);
    expect(result.created).toBe(result.slots);
    expect(result.unassignedTopics).toBeGreaterThan(0);
    for (const row of s.rows("content_items")) expect(row.topic).toBeNull();
  });

  it("respects a disabled platform", async () => {
    const s = store({
      content_cadence: SEEDED_CADENCE.map((row) =>
        row.platform === "linkedin_article" ? { ...row, enabled: false } : row,
      ),
    });
    const result = await run(s);
    expect(result.byPlatform.linkedin_article.slots).toBe(0);
    expect(result.byPlatform.blog.slots).toBeGreaterThan(0);
  });

  it("keeps same-topic items 30 days apart across the stored rows", async () => {
    const s = store();
    await run(s);
    const byTopic = new Map<string, number[]>();
    for (const row of s.rows("content_items")) {
      if (!row.topic || row.parent_item_id != null) continue;
      const t = row.topic as string;
      byTopic.set(t, [...(byTopic.get(t) ?? []), new Date(row.scheduled_at as string).getTime()]);
    }
    for (const [topic, times] of byTopic) {
      const sorted = [...times].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(sorted[i] - sorted[i - 1], `topic "${topic}" repeats too soon`).toBeGreaterThanOrEqual(
          30 * DAY_MS,
        );
      }
    }
  });
});
