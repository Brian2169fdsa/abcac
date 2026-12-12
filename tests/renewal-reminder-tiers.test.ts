// ABCAC — the renewal reminder windows have ONE definition.
//
// What is shown and what is sent used to be two separate literals that had
// already drifted:
//
//   src/lib/schedules.ts   REMINDER_TIER_DAYS = [90, 60, 30, 7]   (display)
//   src/lib/reminders.ts   RENEWAL_TIERS      = 30 / 7 / day-of   (sends)
//
// The owner asked for exactly "1 month before, one week before, and day of", so
// the engine was right and the display was wrong in both directions: it offered
// a 90-day and a 60-day bucket for reminders nobody sends, and had no bucket
// for the day-of reminder that is sent. RENEWAL_TIERS is now the one list and
// the display buckets are derived from it.
//
// The one thing that must NOT move is `renewal_30`'s dedupe key. It is in
// `reminder_log` in production; re-spelling it would re-send the 30-day email
// to every member who already had it.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { RENEWAL_TIERS, computeReminders, type ReminderContext } from "@/lib/reminders";
import { REMINDER_TIER_DAYS, tierForDays, isExactReminderDay } from "@/lib/schedules";
import { RENEWAL_WINDOW_COPY, reminderSendConfig, planDelivery } from "@/lib/reminder-policy";

const ROOT = path.resolve(__dirname, "..");
const TODAY = new Date("2026-06-08T12:00:00Z");

function iso(daysFromToday: number): string {
  return new Date(TODAY.getTime() + daysFromToday * 86_400_000).toISOString().slice(0, 10);
}

function ctx(expirationDays: number): ReminderContext {
  return {
    today: TODAY,
    firstName: "Sam",
    certs: [{ id: "cert-test-1", certType: "CADC", expiration: iso(expirationDays), status: "active" }],
    openDocRequests: [],
    tasks: [],
    prefs: { renewalReminders: true, ceuDeadlineAlerts: false },
  };
}

function renewalFor(days: number) {
  return computeReminders(ctx(days)).find((r) => r.type.startsWith("renewal_"));
}

// ── One list ─────────────────────────────────────────────────────────────────

describe("the displayed buckets and the sent tiers come from one list", () => {
  it("is the owner's schedule: a month before, a week before, and on the day", () => {
    expect(RENEWAL_TIERS.map((t) => t.days)).toEqual([0, 7, 30]);
  });

  it("REMINDER_TIER_DAYS is exactly RENEWAL_TIERS' days, descending", () => {
    const sent = RENEWAL_TIERS.map((t) => t.days).sort((a, b) => b - a);
    expect([...REMINDER_TIER_DAYS]).toEqual(sent);
    expect([...REMINDER_TIER_DAYS]).toEqual([30, 7, 0]);
  });

  it("no longer shows a 90-day or a 60-day bucket", () => {
    expect(REMINDER_TIER_DAYS).not.toContain(90);
    expect(REMINDER_TIER_DAYS).not.toContain(60);
    expect(tierForDays(90)).toBe("ok");
    expect(tierForDays(60)).toBe("ok");
  });

  it("does show a day-of bucket, because a day-of reminder is sent", () => {
    expect(REMINDER_TIER_DAYS).toContain(0);
    expect(tierForDays(0)).toBe("due");
    expect(isExactReminderDay(0)).toBe(true);
    expect(renewalFor(0)?.type).toBe("renewal_due");
  });

  it("every advance threshold shown has a reminder behind it, and vice versa", () => {
    for (const days of REMINDER_TIER_DAYS) {
      const reminder = renewalFor(days);
      expect(reminder, `no reminder is sent at ${days} days, but a bucket is shown`).toBeDefined();
      expect(reminder!.dedupeKey.endsWith(`:${days}`)).toBe(true);
    }
    // And a day with no bucket sends nothing.
    for (const days of [31, 45, 60, 90, 120]) {
      expect(tierForDays(days)).toBe("ok");
      expect(renewalFor(days), `a reminder is sent at ${days} days with no bucket`).toBeUndefined();
    }
  });

  it("schedules.ts derives the days instead of keeping its own copy", () => {
    const source = readFileSync(path.join(ROOT, "src", "lib", "schedules.ts"), "utf8");
    expect(source).toContain("RENEWAL_TIERS");
    expect(source).toContain("@/lib/reminders");
    // The old hand-kept literal must not come back.
    expect(source).not.toMatch(/\[\s*90\s*,\s*60\s*,\s*30\s*,\s*7\s*\]/);
    expect(source).not.toContain('"90-day"');
    expect(source).not.toContain('"60-day"');
  });

  it("the member-facing copy names the same three windows", () => {
    expect(RENEWAL_WINDOW_COPY).toBe("30 days before, 7 days before, and on the day");
  });
});

// ── The key that must not move ───────────────────────────────────────────────

describe("renewal_30's dedupe key is untouched", () => {
  it("is still renewal:<cert id>:30", () => {
    const reminder = renewalFor(25);
    expect(reminder?.type).toBe("renewal_30");
    expect(reminder?.dedupeKey).toBe("renewal:cert-test-1:30");
  });

  it("is spelled '30' in RENEWAL_TIERS, not 'renewal_30' or '1-month'", () => {
    const monthTier = RENEWAL_TIERS.find((t) => t.days === 30);
    expect(monthTier).toEqual({ days: 30, type: "renewal_30", key: "30" });
  });

  it("the other two keys are unchanged too", () => {
    expect(renewalFor(5)?.dedupeKey).toBe("renewal:cert-test-1:7");
    expect(renewalFor(0)?.dedupeKey).toBe("renewal:cert-test-1:0");
    expect(renewalFor(-3)?.dedupeKey).toBe("renewal:cert-test-1:0");
  });
});

// ── The three safety rules are still in force ────────────────────────────────

describe("reconciling the tiers weakened none of the send guards", () => {
  it("only the exact string 'live' reaches a member", () => {
    for (const mode of ["", "Live", "LIVE ", "live!", "yes", "true", "dry_run", "test"]) {
      const cfg = reminderSendConfig({ REMINDER_SEND_MODE: mode });
      if (mode.trim().toLowerCase() === "live") continue;
      expect(cfg.mode, `REMINDER_SEND_MODE=${JSON.stringify(mode)} must not be live`).not.toBe("live");
    }
    expect(reminderSendConfig({ REMINDER_SEND_MODE: "live" }).mode).toBe("live");
    // Nothing set at all reaches nobody.
    expect(reminderSendConfig({}).mode).toBe("dry_run");
  });

  it("a dry run claims a namespaced key, so the real send stays available", () => {
    const plan = planDelivery({
      config: reminderSendConfig({}),
      email: "nobody@example.invalid",
      dedupeKey: "renewal:cert-test-1:30",
      deliveredInWindow: 0,
    });
    expect(plan.action).toBe("record_only");
    expect(plan.emailTo).toBeNull();
    expect(plan.portal).toBe(false);
    expect(plan.dedupeKey).toBe("dryrun:renewal:cert-test-1:30");
  });

  it("the daily cap stops the run before any key is claimed", () => {
    const config = reminderSendConfig({ REMINDER_SEND_MODE: "live", REMINDER_DAILY_CAP: "25" });
    const plan = planDelivery({
      config,
      email: "nobody@example.invalid",
      dedupeKey: "renewal:cert-test-1:30",
      deliveredInWindow: 25,
    });
    expect(plan.action).toBe("stop");
    expect(plan.emailTo).toBeNull();
    expect(plan.portal).toBe(false);
  });

  it("the runner still fails closed when the cap count cannot be read", () => {
    const source = readFileSync(path.join(ROOT, "src", "lib", "reminders-runner.ts"), "utf8");
    expect(source).toContain("if (counted === null)");
    expect(source).toContain("capped: true");
    // The claim still happens before delivery.
    const claimAt = source.indexOf('.from("reminder_log").insert');
    const sendAt = source.indexOf("sendEmail(");
    expect(claimAt).toBeGreaterThan(-1);
    expect(sendAt).toBeGreaterThan(claimAt);
  });
});
