// ABCAC — content engine shared types.
//
// Mirrors the schema in supabase/migrations/070_content_engine.sql. Kept free of
// any Supabase import so the planner stays a pure, unit-testable module.

import { DISPLAY_TIME_ZONE } from "@/lib/format";

export const PLATFORMS = ["blog", "facebook", "linkedin_post", "linkedin_article"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const STATUSES = [
  "planned",
  "drafting",
  "needs_review",
  "approved",
  "scheduled",
  "published",
  "failed",
  "skipped",
] as const;
export type ContentStatus = (typeof STATUSES)[number];

/** Platforms that can carry a post promoting a blog article. */
export const PROMO_PLATFORMS = ["facebook", "linkedin_post"] as const;
export type PromoPlatform = (typeof PROMO_PLATFORMS)[number];

export type CadenceFrequency = "weekly" | "monthly_nth_dow";

/**
 * One platform's publishing rhythm. Matches a public.content_cadence row.
 * Day numbers are JS `getDay()` values: 0 = Sunday … 6 = Saturday.
 */
export interface CadenceRule {
  platform: Platform;
  enabled: boolean;
  frequency: CadenceFrequency;
  /** Used by `weekly`: which weekdays carry a slot. */
  daysOfWeek: number[];
  /** Used by `monthly_nth_dow`: which occurrences, e.g. [1, 3] for 1st + 3rd. */
  nthOccurrences: number[];
  /** Used by `monthly_nth_dow`: which weekday those occurrences fall on. */
  weekday: number | null;
  /** Local wall-clock time, "HH:MM" or "HH:MM:SS". */
  timeOfDay: string;
}

/** Engine-wide settings. Matches the single public.content_settings row. */
export interface ContentSettings {
  timezone: string;
  paused: boolean;
  autoPublish: boolean;
  minTopicGapDays: number;
  planningHorizonDays: number;
  alertEmail: string | null;
  imageStyleGuide: string | null;
}

export const DEFAULT_SETTINGS: ContentSettings = {
  timezone: DISPLAY_TIME_ZONE,
  paused: false,
  autoPublish: false,
  minTopicGapDays: 30,
  planningHorizonDays: 90,
  alertEmail: null,
  imageStyleGuide: null,
};

/** A single opening in the calendar, before any topic is attached. */
export interface Slot {
  platform: Platform;
  /** The exact UTC instant the item is due. */
  scheduledAt: Date;
  /** The civil date in the configured zone, "YYYY-MM-DD". */
  localDate: string;
}

/** A topic the planner may draw from. Matches a public.content_topics row. */
export interface TopicCandidate {
  id: string;
  topic: string;
  category: string | null;
  /** Lower sorts first when several topics are equally stale. */
  priority: number;
}

/** A past or future use of a topic, used to enforce the no-repeat window. */
export interface TopicUsage {
  topic: string;
  at: Date;
}

/**
 * A slot with a topic attached, ready to become a content_items row.
 * `promoOf` is the `plannedSlot` of the blog article this post promotes, or
 * null for a standalone item. Because a blog slot is unique per instant, that
 * timestamp identifies the parent without needing a database id — the runner
 * resolves it to a real `parent_item_id` after the blog rows are inserted.
 */
export interface PlannedItem {
  platform: Platform;
  scheduledAt: Date;
  plannedSlot: Date;
  localDate: string;
  topic: string | null;
  topicId: string | null;
  category: string | null;
  promoOf: Date | null;
}

export interface PlanOutcome {
  items: PlannedItem[];
  /** Slots the no-repeat rule left without a topic (staff must fill these in). */
  unassigned: number;
  /** Blog slots that found no eligible promo slot on either platform. */
  blogsWithoutPromo: number;
}
