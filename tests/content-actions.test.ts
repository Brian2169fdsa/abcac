import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient } from "./helpers/supabase-fake";

// The content dashboard actions, exercised for their two jobs: refusing a
// caller who is not staff, and refusing input the database would reject
// anyway — so the error lands on the form instead of as a constraint violation.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => serverRef.current!.client,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  createTopic,
  rescheduleContentItem,
  skipContentItem,
  unskipContentItem,
  updateCadence,
  updateContentSettings,
  verifyFact,
  type CadenceInput,
  type ContentSettingsInput,
} from "@/app/(admin)/admin/content/actions";

/** A caller with the given role; content_items writes return `updated` rows. */
function setup(opts: {
  user?: { id: string } | null;
  role?: string | null;
  updated?: unknown[];
  timezone?: string;
  insertError?: { message: string };
}) {
  const {
    user = { id: "admin-1" },
    role = "admin",
    updated = [{ id: "item-1" }],
    timezone = "America/Phoenix",
    insertError,
  } = opts;

  serverRef.current = makeClient(user, (table, op) => {
    if (table === "profiles") return { data: { portal_role: role } };
    if (table === "content_settings" && op === "select") {
      return { data: { timezone, min_topic_gap_days: 30, planning_horizon_days: 90 } };
    }
    if (op === "insert" && insertError) return { data: null, error: insertError };
    if (op === "update") return { data: updated };
    return { data: null };
  });
}

const payloadFor = (table: string, op: "update" | "insert") =>
  serverRef.current!.callsFor(table, op)[0]?.payload as Record<string, unknown> | undefined;

const SETTINGS: ContentSettingsInput = {
  paused: false,
  autoPublish: false,
  minTopicGapDays: 30,
  planningHorizonDays: 90,
  alertEmail: "",
  imageStyleGuide: "",
};

const CADENCE: CadenceInput = {
  platform: "blog",
  enabled: true,
  frequency: "weekly",
  daysOfWeek: [2],
  nthOccurrences: [],
  weekday: null,
  timeOfDay: "08:00",
};

beforeEach(() => {
  serverRef.current = null;
});

describe("authorization — every action is staff-only", () => {
  const cases: [string, () => Promise<{ ok: boolean }>][] = [
    ["rescheduleContentItem", () => rescheduleContentItem("item-1", "2027-01-05T08:00")],
    ["skipContentItem", () => skipContentItem("item-1", "not relevant")],
    ["unskipContentItem", () => unskipContentItem("item-1")],
    ["updateContentSettings", () => updateContentSettings(SETTINGS)],
    ["updateCadence", () => updateCadence(CADENCE)],
    ["createTopic", () => createTopic("A topic", "")],
    ["verifyFact", () => verifyFact("fee.x")],
  ];

  for (const [name, run] of cases) {
    it(`${name} returns unauthorized with no session`, async () => {
      setup({ user: null, role: null });
      expect(await run()).toEqual({ ok: false, error: "unauthorized" });
    });

    it(`${name} forbids a plain member`, async () => {
      setup({ role: "member" });
      expect(await run()).toEqual({ ok: false, error: "forbidden" });
      // And must not have written anything.
      expect(serverRef.current!.callsFor("content_items", "update")).toHaveLength(0);
      expect(serverRef.current!.callsFor("abcac_facts", "update")).toHaveLength(0);
      expect(serverRef.current!.callsFor("content_topics", "insert")).toHaveLength(0);
    });
  }

  it("allows a superadmin, not just an admin", async () => {
    setup({ role: "superadmin" });
    expect(await skipContentItem("item-1", "duplicate topic")).toEqual({ ok: true });
  });
});

describe("rescheduleContentItem", () => {
  it("converts the wall-clock time to the right UTC instant", async () => {
    setup({});
    // 8:00 AM in Phoenix (UTC-7, no DST) is 15:00Z.
    expect(await rescheduleContentItem("item-1", "2027-01-05T08:00")).toEqual({ ok: true });
    expect(payloadFor("content_items", "update")).toEqual({
      scheduled_at: "2027-01-05T15:00:00.000Z",
    });
  });

  it("uses the configured zone, not the server's", async () => {
    setup({ timezone: "America/New_York" });
    // 8:00 AM Eastern in January is 13:00Z.
    await rescheduleContentItem("item-1", "2027-01-05T08:00");
    expect(payloadFor("content_items", "update")).toEqual({
      scheduled_at: "2027-01-05T13:00:00.000Z",
    });
  });

  it("never touches planned_slot, so the planner keeps the slot claimed", async () => {
    setup({});
    await rescheduleContentItem("item-1", "2027-01-05T08:00");
    expect(payloadFor("content_items", "update")).not.toHaveProperty("planned_slot");
  });

  it("rejects a malformed date or time", async () => {
    for (const bad of ["", "2027-01-05", "05/01/2027 08:00", "2027-01-05T08:00:00", "2027-13-05T08:00", "2027-01-05T25:00", "2027-01-05T08:61"]) {
      setup({});
      expect(await rescheduleContentItem("item-1", bad)).toEqual({
        ok: false,
        error: "invalid_datetime",
      });
      expect(serverRef.current!.callsFor("content_items", "update")).toHaveLength(0);
    }
  });

  it("rejects a missing id before checking anything else", async () => {
    setup({});
    expect(await rescheduleContentItem("", "2027-01-05T08:00")).toEqual({
      ok: false,
      error: "bad_request",
    });
  });

  it("reports when nothing was updated — a published item cannot move", async () => {
    setup({ updated: [] });
    expect(await rescheduleContentItem("item-1", "2027-01-05T08:00")).toEqual({
      ok: false,
      error: "not_reschedulable",
    });
  });
});

describe("skipContentItem", () => {
  it("stores the reason the database requires", async () => {
    setup({});
    expect(await skipContentItem("item-1", "  covered by another post  ")).toEqual({ ok: true });
    expect(payloadFor("content_items", "update")).toEqual({
      status: "skipped",
      skip_reason: "covered by another post",
    });
  });

  it("refuses an empty or whitespace-only reason", async () => {
    for (const bad of ["", "   "]) {
      setup({});
      expect(await skipContentItem("item-1", bad)).toEqual({
        ok: false,
        error: "reason_required",
      });
      expect(serverRef.current!.callsFor("content_items", "update")).toHaveLength(0);
    }
  });

  it("refuses an over-long reason", async () => {
    setup({});
    expect(await skipContentItem("item-1", "x".repeat(501))).toEqual({
      ok: false,
      error: "reason_too_long",
    });
  });

  it("reports when nothing was updated — a published item cannot be skipped", async () => {
    setup({ updated: [] });
    expect(await skipContentItem("item-1", "changed our mind")).toEqual({
      ok: false,
      error: "not_skippable",
    });
  });
});

describe("unskipContentItem", () => {
  it("returns the item to planned and clears the stale reason and approval", async () => {
    setup({});
    expect(await unskipContentItem("item-1")).toEqual({ ok: true });
    // Not back to whatever it was before: an item that was approved, skipped,
    // then restored must be looked at again rather than regain its approval.
    expect(payloadFor("content_items", "update")).toEqual({
      status: "planned",
      skip_reason: null,
      approved_by: null,
    });
  });

  it("reports when the item was not skipped", async () => {
    setup({ updated: [] });
    expect(await unskipContentItem("item-1")).toEqual({ ok: false, error: "not_skipped" });
  });
});

describe("updateContentSettings validation", () => {
  it("accepts a sane payload", async () => {
    setup({});
    expect(await updateContentSettings(SETTINGS)).toEqual({ ok: true });
  });

  it("never writes the time zone — it is fixed, not a setting", async () => {
    setup({});
    await updateContentSettings(SETTINGS);
    expect(payloadFor("content_settings", "update")).not.toHaveProperty("timezone");
  });

  it("ignores a crafted timezone in the payload", async () => {
    setup({});
    // The type has no `timezone`, but a hand-rolled request could still carry
    // one. Changing it would shift future scheduling AND re-label every item
    // already on the calendar, so the action must drop it on the floor.
    const crafted = { ...SETTINGS, timezone: "Pacific/Kiritimati" } as ContentSettingsInput;
    expect(await updateContentSettings(crafted)).toEqual({ ok: true });
    expect(payloadFor("content_settings", "update")).not.toHaveProperty("timezone");
  });

  it("bounds the no-repeat window and the horizon", async () => {
    for (const gap of [-1, 366, 1.5]) {
      setup({});
      expect(await updateContentSettings({ ...SETTINGS, minTopicGapDays: gap })).toEqual({
        ok: false,
        error: "invalid_gap",
      });
    }
    for (const horizon of [0, 731, 2.5]) {
      setup({});
      expect(await updateContentSettings({ ...SETTINGS, planningHorizonDays: horizon })).toEqual({
        ok: false,
        error: "invalid_horizon",
      });
    }
  });

  it("validates the alert email but allows it to be empty", async () => {
    setup({});
    expect(await updateContentSettings({ ...SETTINGS, alertEmail: "not-an-email" })).toEqual({
      ok: false,
      error: "invalid_email",
    });
    setup({});
    expect(await updateContentSettings({ ...SETTINGS, alertEmail: "" })).toEqual({ ok: true });
    expect(payloadFor("content_settings", "update")).toMatchObject({ alert_email: null });
  });

  it("records who changed the settings", async () => {
    setup({});
    await updateContentSettings(SETTINGS);
    expect(payloadFor("content_settings", "update")).toMatchObject({ updated_by: "admin-1" });
  });
});

describe("updateCadence validation", () => {
  it("accepts a weekly rule", async () => {
    setup({});
    expect(await updateCadence(CADENCE)).toEqual({ ok: true });
    expect(payloadFor("content_cadence", "update")).toMatchObject({
      frequency: "weekly",
      days_of_week: [2],
      time_of_day: "08:00:00",
    });
  });

  it("mirrors the DB's shape rule: weekly needs at least one day", async () => {
    setup({});
    expect(await updateCadence({ ...CADENCE, daysOfWeek: [] })).toEqual({
      ok: false,
      error: "weekly_needs_days",
    });
  });

  it("mirrors the DB's shape rule: monthly needs occurrences and a weekday", async () => {
    setup({});
    expect(
      await updateCadence({
        ...CADENCE,
        frequency: "monthly_nth_dow",
        daysOfWeek: [],
        nthOccurrences: [],
        weekday: 4,
      }),
    ).toEqual({ ok: false, error: "monthly_needs_weekday" });

    setup({});
    expect(
      await updateCadence({
        ...CADENCE,
        frequency: "monthly_nth_dow",
        nthOccurrences: [1, 3],
        weekday: null,
      }),
    ).toEqual({ ok: false, error: "monthly_needs_weekday" });
  });

  it("accepts a valid monthly rule", async () => {
    setup({});
    expect(
      await updateCadence({
        platform: "linkedin_article",
        enabled: true,
        frequency: "monthly_nth_dow",
        daysOfWeek: [],
        nthOccurrences: [1, 3],
        weekday: 4,
        timeOfDay: "09:00",
      }),
    ).toEqual({ ok: true });
  });

  it("rejects an unknown platform or frequency", async () => {
    setup({});
    expect(await updateCadence({ ...CADENCE, platform: "tiktok" })).toEqual({
      ok: false,
      error: "invalid_platform",
    });
    setup({});
    expect(await updateCadence({ ...CADENCE, frequency: "hourly" })).toEqual({
      ok: false,
      error: "invalid_frequency",
    });
  });

  it("rejects a malformed time", async () => {
    for (const bad of ["8:00", "08:00:00", "25:00", "08:61", ""]) {
      setup({});
      expect(await updateCadence({ ...CADENCE, timeOfDay: bad })).toEqual({
        ok: false,
        error: "invalid_time",
      });
    }
  });

  it("drops out-of-range and duplicate day numbers", async () => {
    setup({});
    await updateCadence({ ...CADENCE, daysOfWeek: [2, 2, 9, -1, 5] });
    expect(payloadFor("content_cadence", "update")).toMatchObject({ days_of_week: [2, 5] });
  });
});

describe("createTopic", () => {
  it("stores a trimmed backlog topic", async () => {
    setup({});
    expect(await createTopic("  Documenting supervision  ", " Clinical & Treatment ")).toEqual({
      ok: true,
    });
    expect(payloadFor("content_topics", "insert")).toMatchObject({
      topic: "Documenting supervision",
      source: "backlog",
      category: "Clinical & Treatment",
      created_by: "admin-1",
    });
  });

  it("requires a topic", async () => {
    setup({});
    expect(await createTopic("   ", "")).toEqual({ ok: false, error: "topic_required" });
  });

  it("maps the unique-index violation to a readable error", async () => {
    setup({ insertError: { message: 'duplicate key value violates unique constraint "x"' } });
    expect(await createTopic("Exams", "")).toEqual({ ok: false, error: "topic_exists" });
  });

  it("stores a null category when none is given", async () => {
    setup({});
    await createTopic("A topic", "  ");
    expect(payloadFor("content_topics", "insert")).toMatchObject({ category: null });
  });
});

describe("verifyFact", () => {
  it("attaches the confirming human, as the DB constraint requires", async () => {
    setup({});
    expect(await verifyFact("fee.certification_renewal_two_year")).toEqual({ ok: true });
    const payload = payloadFor("abcac_facts", "update")!;
    expect(payload.verified).toBe(true);
    expect(payload.verified_by).toBe("admin-1");
    expect(typeof payload.verified_at).toBe("string");
  });

  it("rejects a missing key", async () => {
    setup({});
    expect(await verifyFact("")).toEqual({ ok: false, error: "bad_request" });
  });
});
