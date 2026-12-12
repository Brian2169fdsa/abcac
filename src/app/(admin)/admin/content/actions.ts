"use server";

// ABCAC — content engine dashboard actions.
//
// Every action RE-READS the caller's portal_role from the cookie-bound session
// and gates with isAdminRole before touching anything — the client never
// carries authorization. Writes then go through the user's RLS-bound client, so
// the admin_all_content_* policies must pass as well. Same shape as
// automation/actions.ts, two independent gates as the build spec requires.
//
// Nothing here generates, writes or publishes content: Chunk 2 is the dashboard
// only. The planner action just re-runs the Chunk 1 slot filler.

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { runContentPlanner, type PlanRunResult } from "@/lib/content/plan-runner";
import { getContentSettings } from "@/lib/content/settings";
import { zonedTimeToUtc } from "@/lib/content/zoned-time";
import { logAndMask } from "@/lib/member-safe-error";
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

export type ActionResult = { ok: true } | { ok: false; error: string };
export type PlanActionResult =
  | { ok: true; result: PlanRunResult }
  | { ok: false; error: string };

const PAGES = [
  "/admin/content",
  "/admin/content/list",
  "/admin/content/settings",
  "/admin/content/topics",
  "/admin/content/facts",
];

function revalidateAll(itemId?: string) {
  for (const page of PAGES) revalidatePath(page);
  if (itemId) revalidatePath(`/admin/content/${itemId}`);
}

/** Re-read the caller from the cookie session. */
async function requireAdmin(): Promise<
  { ok: true; userId: string } | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminRole(profile?.portal_role ?? null)) return { ok: false, error: "forbidden" };

  return { ok: true, userId: user.id };
}

/**
 * Statuses a dashboard edit may touch. A published item is deliberately NOT
 * among them: it is already live on /blog or a social account, so moving its
 * date or skipping it here would only make the record disagree with reality.
 */
const EDITABLE = ["planned", "drafting", "needs_review", "approved", "scheduled", "failed"];

/** "YYYY-MM-DDTHH:mm" as produced by a datetime-local input. */
const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * Move an item to a new date/time. The value is a WALL-CLOCK time in the
 * engine's zone (what the calendar shows), converted here to the UTC instant
 * the column stores.
 *
 * Only `scheduled_at` moves. `planned_slot` is immutable by trigger
 * (migration 070), so the planner keeps treating the original slot as claimed
 * and never refills the date staff moved this item off.
 */
export async function rescheduleContentItem(
  itemId: string,
  localDateTime: string,
): Promise<ActionResult> {
  if (!itemId) return { ok: false, error: "bad_request" };

  const match = LOCAL_DATETIME.exec((localDateTime ?? "").trim());
  if (!match) return { ok: false, error: "invalid_datetime" };

  const [, year, month, day, hour, minute] = match;
  const parts = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
  };
  if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31) {
    return { ok: false, error: "invalid_datetime" };
  }
  if (Number(hour) > 23 || Number(minute) > 59) {
    return { ok: false, error: "invalid_datetime" };
  }

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const settings = await getContentSettings(sb);
  const at = zonedTimeToUtc(parts, Number(hour), Number(minute), settings.timezone);
  if (Number.isNaN(at.getTime())) return { ok: false, error: "invalid_datetime" };

  const { data, error } = await sb
    .from("content_items")
    .update({ scheduled_at: at.toISOString() })
    .eq("id", itemId)
    .in("status", EDITABLE)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };
  // No row came back: either the id is unknown or the item is published.
  if (!data || data.length === 0) return { ok: false, error: "not_reschedulable" };

  revalidateAll(itemId);
  return { ok: true };
}

/**
 * Skip an item. A reason is required — the DB's
 * content_items_skip_has_reason CHECK enforces it too, so a skipped row can
 * always answer "why isn't this going out?".
 */
export async function skipContentItem(itemId: string, reason: string): Promise<ActionResult> {
  if (!itemId) return { ok: false, error: "bad_request" };
  const trimmed = (reason ?? "").trim();
  if (!trimmed) return { ok: false, error: "reason_required" };
  if (trimmed.length > 500) return { ok: false, error: "reason_too_long" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { data, error } = await sb
    .from("content_items")
    .update({ status: "skipped", skip_reason: trimmed })
    .eq("id", itemId)
    .in("status", EDITABLE)
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };
  if (!data || data.length === 0) return { ok: false, error: "not_skippable" };

  revalidateAll(itemId);
  return { ok: true };
}

/**
 * Un-skip an item, back to `planned`.
 *
 * Deliberately NOT back to whatever it was before: an item that was approved,
 * then skipped, has to be looked at again rather than silently regaining its
 * approval. The stale reason is cleared so the row does not read as skipped.
 */
export async function unskipContentItem(itemId: string): Promise<ActionResult> {
  if (!itemId) return { ok: false, error: "bad_request" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { data, error } = await sb
    .from("content_items")
    .update({ status: "planned", skip_reason: null, approved_by: null })
    .eq("id", itemId)
    .eq("status", "skipped")
    .select("id");
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };
  if (!data || data.length === 0) return { ok: false, error: "not_skipped" };

  revalidateAll(itemId);
  return { ok: true };
}

export interface DraftInput {
  title: string;
  topic: string;
  category: string;
  body: string;
  excerpt: string;
  /** Blog only — becomes the public URL at /blog/<slug>. */
  slug: string;
}

/** A blog slug becomes a public URL, so keep it to the shape /blog already uses. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Edit an item's content by hand.
 *
 * Two status rules, both deliberate:
 *
 *  1. Writing into a `planned` item makes it `drafting` — a plan with a body is
 *     no longer just a plan.
 *  2. Editing the title or body of an `approved` or `scheduled` item sends it
 *     back to `needs_review` and clears the accuracy check and the approver.
 *     The check was run against the OLD text; leaving it in place would let
 *     edited copy inherit an approval it never earned. The database would
 *     refuse the write anyway — its accuracy gate requires a clean check for
 *     those statuses — so doing it here turns a constraint violation into an
 *     explainable outcome.
 */
export async function updateContentDraft(
  itemId: string,
  input: DraftInput,
): Promise<ActionResult> {
  if (!itemId) return { ok: false, error: "bad_request" };

  const title = (input.title ?? "").trim();
  const body = (input.body ?? "").trim();
  const slug = (input.slug ?? "").trim().toLowerCase();

  if (title.length > 300) return { ok: false, error: "title_too_long" };
  if (body.length > 100_000) return { ok: false, error: "body_too_long" };
  if (slug && !SLUG.test(slug)) return { ok: false, error: "invalid_slug" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();

  const { data: current } = await sb
    .from("content_items")
    .select("status, title, body, platform")
    .eq("id", itemId)
    .maybeSingle();
  const row = current as
    | { status: string; title: string | null; body: string | null; platform: string }
    | null;
  if (!row) return { ok: false, error: "not_found" };
  if (!EDITABLE.includes(row.status)) return { ok: false, error: "not_editable" };

  const patch: Record<string, unknown> = {
    title: title || null,
    topic: (input.topic ?? "").trim() || null,
    category: (input.category ?? "").trim() || null,
    body: body || null,
    excerpt: (input.excerpt ?? "").trim() || null,
  };
  // Only a blog article has a public URL.
  if (row.platform === "blog") patch.slug = slug || null;

  const contentChanged = title !== (row.title ?? "") || body !== (row.body ?? "");

  if (contentChanged && (row.status === "approved" || row.status === "scheduled")) {
    patch.status = "needs_review";
    patch.accuracy_checked_at = null;
    patch.approved_by = null;
  } else if (row.status === "planned" && body) {
    patch.status = "drafting";
  }

  const { error } = await sb.from("content_items").update(patch).eq("id", itemId);
  if (error) {
    // The unique index on a blog slug is the one collision staff can cause.
    if (/duplicate key/i.test(error.message)) return { ok: false, error: "slug_taken" };
    return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };
  }

  revalidateAll(itemId);
  return { ok: true };
}

/** Fill the calendar to the configured horizon. Safe to run repeatedly. */
export async function runPlannerNow(): Promise<PlanActionResult> {
  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  try {
    const result = await runContentPlanner(sb, { createdBy: caller.userId });
    revalidateAll();
    return { ok: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : "planner_failed";
    console.error("[content-planner]", message);
    return { ok: false, error: message };
  }
}

// ───────────────────────── settings ─────────────────────────

/**
 * Note what is NOT here: `timezone`.
 *
 * content_settings.timezone drives both the planner's slot maths and how the
 * calendar renders, while the rest of the portal renders through
 * @/lib/format's fixed DISPLAY_TIME_ZONE. Letting staff edit it therefore did
 * two unwanted things at once: it shifted future scheduling, and it silently
 * re-labelled every item already on the calendar — the same stored instant
 * reading as a different time, with nothing having moved — leaving the content
 * calendar disagreeing with every other date in the admin console.
 *
 * So the zone is fixed and this action cannot change it. The column stays, so
 * making it configurable later is a deliberate decision that thinks the display
 * side through, rather than a text box that can desynchronise the engine.
 */
export interface ContentSettingsInput {
  paused: boolean;
  autoPublish: boolean;
  minTopicGapDays: number;
  planningHorizonDays: number;
  alertEmail: string;
  imageStyleGuide: string;
}

export async function updateContentSettings(input: ContentSettingsInput): Promise<ActionResult> {
  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const gap = Number(input.minTopicGapDays);
  if (!Number.isInteger(gap) || gap < 0 || gap > 365) return { ok: false, error: "invalid_gap" };

  const horizon = Number(input.planningHorizonDays);
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 730) {
    return { ok: false, error: "invalid_horizon" };
  }

  const alertEmail = (input.alertEmail ?? "").trim();
  if (alertEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail)) {
    return { ok: false, error: "invalid_email" };
  }

  const sb = createSupabaseServerClient();
  // `timezone` is deliberately absent from this payload — see the note on
  // ContentSettingsInput. A crafted request carrying one cannot change it.
  const { error } = await sb
    .from("content_settings")
    .update({
      paused: Boolean(input.paused),
      auto_publish: Boolean(input.autoPublish),
      min_topic_gap_days: gap,
      planning_horizon_days: horizon,
      alert_email: alertEmail || null,
      image_style_guide: (input.imageStyleGuide ?? "").trim() || null,
      updated_at: new Date().toISOString(),
      updated_by: caller.userId,
    })
    .eq("id", true);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}

export interface CadenceInput {
  platform: string;
  enabled: boolean;
  frequency: string;
  daysOfWeek: number[];
  nthOccurrences: number[];
  weekday: number | null;
  timeOfDay: string;
}

const PLATFORM_SET = new Set(["blog", "facebook", "linkedin_post", "linkedin_article"]);

export async function updateCadence(input: CadenceInput): Promise<ActionResult> {
  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  if (!PLATFORM_SET.has(input.platform)) return { ok: false, error: "invalid_platform" };
  if (input.frequency !== "weekly" && input.frequency !== "monthly_nth_dow") {
    return { ok: false, error: "invalid_frequency" };
  }
  if (!/^\d{2}:\d{2}$/.test(input.timeOfDay ?? "")) return { ok: false, error: "invalid_time" };
  const [h, m] = input.timeOfDay.split(":").map(Number);
  if (h > 23 || m > 59) return { ok: false, error: "invalid_time" };

  // Array.from, not spread: no `target` in tsconfig means ES5 output, where
  // spreading a Set needs --downlevelIteration.
  const days = Array.from(new Set((input.daysOfWeek ?? []).map(Number))).filter(
    (d) => Number.isInteger(d) && d >= 0 && d <= 6,
  );
  const nths = Array.from(new Set((input.nthOccurrences ?? []).map(Number))).filter(
    (n) => Number.isInteger(n) && n >= 1 && n <= 5,
  );
  const weekday = input.weekday === null ? null : Number(input.weekday);
  if (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    return { ok: false, error: "invalid_weekday" };
  }

  // Mirror content_cadence_shape_complete: refuse a rule the planner could not
  // read, so the error lands on the form rather than as a constraint violation.
  if (input.frequency === "weekly" && days.length === 0) {
    return { ok: false, error: "weekly_needs_days" };
  }
  if (input.frequency === "monthly_nth_dow" && (nths.length === 0 || weekday === null)) {
    return { ok: false, error: "monthly_needs_weekday" };
  }

  const sb = createSupabaseServerClient();
  const { error } = await sb
    .from("content_cadence")
    .update({
      enabled: Boolean(input.enabled),
      frequency: input.frequency,
      days_of_week: days,
      nth_occurrences: nths,
      weekday,
      time_of_day: `${input.timeOfDay}:00`,
      updated_at: new Date().toISOString(),
      updated_by: caller.userId,
    })
    .eq("platform", input.platform);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}

// ───────────────────────── topics ─────────────────────────

export async function createTopic(topic: string, category: string): Promise<ActionResult> {
  const trimmed = (topic ?? "").trim();
  if (!trimmed) return { ok: false, error: "topic_required" };
  if (trimmed.length > 200) return { ok: false, error: "topic_too_long" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { error } = await sb.from("content_topics").insert({
    topic: trimmed,
    source: "backlog",
    category: (category ?? "").trim() || null,
    created_by: caller.userId,
  });
  if (error) {
    // The unique index on lower(topic) is the planner's dedupe key.
    if (/duplicate key/i.test(error.message)) return { ok: false, error: "topic_exists" };
    return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };
  }

  revalidateAll();
  return { ok: true };
}

export async function setTopicActive(topicId: string, active: boolean): Promise<ActionResult> {
  if (!topicId) return { ok: false, error: "bad_request" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { error } = await sb
    .from("content_topics")
    .update({ active: Boolean(active), updated_at: new Date().toISOString() })
    .eq("id", topicId);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}

// ───────────────────────── facts ─────────────────────────

/**
 * Mark a fact confirmed. This is the gate the whole accuracy story hangs on:
 * until a fact is verified the writer may not quote it, so this action is the
 * one place a human takes responsibility for an ABCAC number.
 */
export async function verifyFact(key: string): Promise<ActionResult> {
  if (!key) return { ok: false, error: "bad_request" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { error } = await sb
    .from("abcac_facts")
    .update({
      verified: true,
      verified_by: caller.userId,
      verified_at: new Date().toISOString(),
    })
    .eq("key", key);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}

/** Withdraw confirmation, putting the fact back out of the writer's reach. */
export async function unverifyFact(key: string): Promise<ActionResult> {
  if (!key) return { ok: false, error: "bad_request" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { error } = await sb
    .from("abcac_facts")
    .update({ verified: false, verified_by: null, verified_at: null })
    .eq("key", key);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}

/**
 * Correct a fact's value. The DB trigger drops its verification on any change,
 * so a corrected number must be re-confirmed before it can be quoted — that is
 * intentional, not a bug to work around here.
 */
export async function updateFactValue(key: string, value: string): Promise<ActionResult> {
  if (!key) return { ok: false, error: "bad_request" };
  const trimmed = (value ?? "").trim();
  if (!trimmed) return { ok: false, error: "value_required" };
  if (trimmed.length > 2000) return { ok: false, error: "value_too_long" };

  const caller = await requireAdmin();
  if (!caller.ok) return caller;

  const sb = createSupabaseServerClient();
  const { error } = await sb.from("abcac_facts").update({ value: trimmed }).eq("key", key);
  if (error) return { ok: false, error: logAndMask("admin/content:write", error, ADMIN_ACTION_FAILED) };

  revalidateAll();
  return { ok: true };
}
