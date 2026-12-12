// The send policy is the thing standing between the reminder engine and 288
// real member profiles. Every rule it makes is pinned here.

import { describe, it, expect } from "vitest";
import {
  DEFAULT_DAILY_CAP,
  describeReminderDelivery,
  describeReminderRun,
  parseDailyCap,
  parseTestRecipients,
  planDelivery,
  reminderPromise,
  reminderSendConfig,
  remindersAreLive,
  type ReminderSendConfig,
} from "@/lib/reminder-policy";

const LIVE: ReminderSendConfig = { mode: "live", allowlist: [], dailyCap: 25, emailConfigured: true };

describe("reminderSendConfig — the default cannot reach anyone", () => {
  it("is dry_run with an empty environment", () => {
    const config = reminderSendConfig({});
    expect(config.mode).toBe("dry_run");
    expect(config.dailyCap).toBe(DEFAULT_DAILY_CAP);
    expect(remindersAreLive(config)).toBe(false);
  });

  it("only the exact word 'live' turns live sending on", () => {
    for (const value of ["", "LIVE ", "live", "yes", "true", "1", "production", "dry_run", "liveish"]) {
      const config = reminderSendConfig({ REMINDER_SEND_MODE: value });
      const shouldBeLive = value.trim().toLowerCase() === "live";
      expect(remindersAreLive(config)).toBe(shouldBeLive);
    }
  });

  it("test mode with no allowlist is downgraded to dry_run", () => {
    const config = reminderSendConfig({ REMINDER_SEND_MODE: "test" });
    expect(config.mode).toBe("dry_run");
    expect(config.downgradedFrom).toBe("test");
  });

  it("test mode keeps the normalized allowlist", () => {
    const config = reminderSendConfig({
      REMINDER_SEND_MODE: "test",
      REMINDER_TEST_RECIPIENTS: " QA@abcac.org, dev@abcac.org ;not-an-address",
    });
    expect(config.mode).toBe("test");
    expect(config.allowlist).toEqual(["qa@abcac.org", "dev@abcac.org"]);
  });

  it("reads the email switch from RESEND_API_KEY", () => {
    expect(reminderSendConfig({}).emailConfigured).toBe(false);
    expect(reminderSendConfig({ RESEND_API_KEY: "re_x" }).emailConfigured).toBe(true);
  });
});

describe("parseTestRecipients / parseDailyCap", () => {
  it("keeps only things that look like addresses", () => {
    expect(parseTestRecipients(undefined)).toEqual([]);
    expect(parseTestRecipients("a@b.com b@c.com, nope")).toEqual(["a@b.com", "b@c.com"]);
  });

  it("falls back to the default cap for anything unusable", () => {
    expect(parseDailyCap("5")).toBe(5);
    expect(parseDailyCap("0")).toBe(0);
    expect(parseDailyCap("12.7")).toBe(12);
    for (const bad of [undefined, null, "", "   ", "many", "-3"]) {
      expect(parseDailyCap(bad)).toBe(DEFAULT_DAILY_CAP);
    }
  });
});

describe("planDelivery — nothing goes out that was not decided first", () => {
  const key = "renewal:c1:30";

  it("dry run records under its own key and sends nothing", () => {
    const plan = planDelivery({
      config: { mode: "dry_run", allowlist: [], dailyCap: 25, emailConfigured: true },
      email: "member@example.org",
      dedupeKey: key,
      deliveredInWindow: 0,
    });
    expect(plan.action).toBe("record_only");
    expect(plan.emailTo).toBeNull();
    expect(plan.portal).toBe(false);
    expect(plan.logMode).toBe("dry_run");
    // The real key stays free, so the live send is still possible afterwards.
    expect(plan.dedupeKey).toBe(`dryrun:${key}`);
    expect(plan.dedupeKey).not.toBe(key);
  });

  it("test mode delivers only to an allowlisted address", () => {
    const config: ReminderSendConfig = { mode: "test", allowlist: ["qa@abcac.org"], dailyCap: 25, emailConfigured: true };
    const allowed = planDelivery({ config, email: "QA@abcac.org", dedupeKey: key, deliveredInWindow: 0 });
    expect(allowed.action).toBe("send");
    expect(allowed.emailTo).toBe("qa@abcac.org");

    for (const email of ["someone@example.org", null, ""]) {
      const blocked = planDelivery({ config, email, dedupeKey: key, deliveredInWindow: 0 });
      expect(blocked.action).toBe("record_only");
      expect(blocked.emailTo).toBeNull();
      expect(blocked.reason).toBe("test_recipient_not_allowlisted");
    }
  });

  it("stops on the cap before anything is claimed", () => {
    const plan = planDelivery({ config: { ...LIVE, dailyCap: 25 }, email: "m@e.org", dedupeKey: key, deliveredInWindow: 25 });
    expect(plan.action).toBe("stop");
    expect(plan.reason).toBe("daily_cap_reached");
    expect(plan.portal).toBe(false);
    expect(plan.emailTo).toBeNull();
  });

  it("a zero cap stops everything", () => {
    expect(planDelivery({ config: { ...LIVE, dailyCap: 0 }, email: "m@e.org", dedupeKey: key, deliveredInWindow: 0 }).action).toBe("stop");
  });

  it("the cap is checked in test mode too", () => {
    const config: ReminderSendConfig = { mode: "test", allowlist: ["qa@abcac.org"], dailyCap: 2, emailConfigured: true };
    expect(planDelivery({ config, email: "qa@abcac.org", dedupeKey: key, deliveredInWindow: 2 }).action).toBe("stop");
  });

  it("live sends with the real key, and writes the portal message with no address", () => {
    const plan = planDelivery({ config: LIVE, email: "member@example.org", dedupeKey: key, deliveredInWindow: 24 });
    expect(plan).toMatchObject({ action: "send", emailTo: "member@example.org", portal: true, logMode: "live", dedupeKey: key });

    const noEmail = planDelivery({ config: LIVE, email: null, dedupeKey: key, deliveredInWindow: 0 });
    expect(noEmail).toMatchObject({ action: "send", emailTo: null, portal: true });
  });
});

describe("member-facing promise", () => {
  it("promises email only when email can actually leave", () => {
    expect(reminderPromise(LIVE)).toContain("Email and portal alerts");
    expect(reminderPromise({ ...LIVE, emailConfigured: false })).toContain("Email delivery is not switched on");
    expect(reminderPromise({ ...LIVE, emailConfigured: false })).not.toContain("Email and portal alerts");
  });

  it("says nothing is automated while the engine is not live", () => {
    const copy = reminderPromise(reminderSendConfig({}));
    expect(copy).toContain("not switched on yet");
    expect(copy).not.toMatch(/\bEmail and portal alerts\b/);
  });

  it("states the schedule the owner asked for", () => {
    expect(reminderPromise(LIVE)).toContain("30 days before, 7 days before, and on the day");
  });
});

describe("staff-facing descriptions", () => {
  it("says what the next run will do", () => {
    expect(describeReminderDelivery(reminderSendConfig({}))).toContain("Dry run");
    expect(describeReminderDelivery(LIVE)).toContain("Live");
    expect(describeReminderDelivery({ ...LIVE, emailConfigured: false })).toContain("RESEND_API_KEY unset");
    expect(describeReminderDelivery(reminderSendConfig({}))).toContain("cap 25 per 24h");
  });

  it("never reports a dry run as a send", () => {
    const note = describeReminderRun({ mode: "dry_run", remindersSent: 0, emailsSent: 0, recordedOnly: 4, capped: false });
    expect(note).toContain("nothing was sent");
    expect(describeReminderRun({ mode: "live", remindersSent: 2, emailsSent: 2, recordedOnly: 0, capped: false })).toContain("2 reminder(s) delivered");
    expect(describeReminderRun({ mode: "live", remindersSent: 0, emailsSent: 0, recordedOnly: 0, capped: true })).toContain("cap");
  });
});
