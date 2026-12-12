import { describe, it, expect } from "vitest";
import { computeReminders, daysUntil, type ReminderContext } from "@/lib/reminders";

const TODAY = new Date("2026-06-08T12:00:00Z");

function iso(daysFromToday: number): string {
  return new Date(TODAY.getTime() + daysFromToday * 86_400_000).toISOString().slice(0, 10);
}

function ctx(over: Partial<ReminderContext> = {}): ReminderContext {
  return {
    today: TODAY,
    firstName: "Sam",
    certs: [],
    openDocRequests: [],
    tasks: [],
    prefs: { renewalReminders: true, ceuDeadlineAlerts: true },
    ...over,
  };
}

describe("daysUntil", () => {
  it("is positive for future, negative for past", () => {
    expect(daysUntil(TODAY, iso(30))).toBe(30);
    expect(daysUntil(TODAY, iso(-5))).toBe(-5);
  });
});

describe("renewal reminders", () => {
  // The owner's schedule: one month before the renewal is due, one week
  // before, and on the day. "One month" is 30 days (see RENEWAL_TIERS).
  it("emits only the smallest crossed tier", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(25), status: "active" }] }));
    const renewals = r.filter((x) => x.type.startsWith("renewal_"));
    expect(renewals).toHaveLength(1);
    expect(renewals[0].type).toBe("renewal_30");
    expect(renewals[0].dedupeKey).toBe("renewal:c1:30");
  });

  it("uses the month window at 30 days out and not at 31", () => {
    const at30 = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(30), status: "active" }] }));
    expect(at30.find((x) => x.type.startsWith("renewal_"))?.type).toBe("renewal_30");
    const at31 = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(31), status: "active" }] }));
    expect(at31.some((x) => x.type.startsWith("renewal_"))).toBe(false);
  });

  it("uses the week window inside 7 days", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(5), status: "active" }] }));
    const renewal = r.find((x) => x.type.startsWith("renewal_"));
    expect(renewal?.type).toBe("renewal_7");
    expect(renewal?.dedupeKey).toBe("renewal:c1:7");
  });

  it("uses the day-of window on the expiration date and after it", () => {
    const today = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(0), status: "active" }] }));
    const onDay = today.find((x) => x.type.startsWith("renewal_"));
    expect(onDay?.type).toBe("renewal_due");
    expect(onDay?.dedupeKey).toBe("renewal:c1:0");
    expect(onDay?.subject).toContain("expires today");

    const past = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(-3), status: "active" }] }));
    // Same key, so a credential that has slipped past its date is not nagged
    // again every day.
    expect(past.find((x) => x.type.startsWith("renewal_"))?.dedupeKey).toBe("renewal:c1:0");
  });

  it("each window has its own dedupe key, so all three can be sent in turn", () => {
    const keys = [30, 7, 0].map(
      (days) =>
        computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(days), status: "active" }] }))
          .find((x) => x.type.startsWith("renewal_"))!.dedupeKey,
    );
    expect(new Set(keys).size).toBe(3);
  });

  it("does not fire more than a month out", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(120), status: "active" }] }));
    expect(r.some((x) => x.type.startsWith("renewal_"))).toBe(false);
  });

  it("respects the renewal_reminders preference", () => {
    const r = computeReminders(
      ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(20), status: "active" }], prefs: { renewalReminders: false, ceuDeadlineAlerts: true } }),
    );
    expect(r.some((x) => x.type.startsWith("renewal_"))).toBe(false);
  });

  it("ignores inactive certs", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(20), status: "expired" }] }));
    expect(r).toHaveLength(0);
  });
});

describe("CEU shortfall", () => {
  it("fires within 60 days when CEUs are unmet", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(45), status: "active", ceuMet: false }] }));
    expect(r.some((x) => x.type === "ceu_shortfall")).toBe(true);
  });

  it("does not fire when CEUs are met", () => {
    const r = computeReminders(ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(45), status: "active", ceuMet: true }] }));
    expect(r.some((x) => x.type === "ceu_shortfall")).toBe(false);
  });

  it("is not sent when ABCAC has published no CEU requirement for the credential", () => {
    // Chunk 14 lets a cert_schedules CEU figure be NULL — "we have never
    // published this number" — instead of silently meaning 40. A member whose
    // credential has no published requirement (e.g. CPRS-A) must not be
    // chased for hours that may not exist.
    const r = computeReminders(
      ctx({
        certs: [
          // 20 days out: inside both the CEU window (60) and the renewal
          // month window (30), so the two can be told apart.
          { id: "c1", certType: "CPRS-A", expiration: iso(20), status: "active", ceuMet: false, ceuRequirementKnown: false },
        ],
      }),
    );
    expect(r.some((x) => x.type === "ceu_shortfall")).toBe(false);
    // The renewal notice itself still goes out — the date is not in doubt.
    expect(r.some((x) => x.type.startsWith("renewal_"))).toBe(true);
  });

  it("is still sent when the requirement is known, or the caller cannot tell", () => {
    for (const known of [true, undefined]) {
      const r = computeReminders(
        ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(45), status: "active", ceuMet: false, ceuRequirementKnown: known }] }),
      );
      expect(r.some((x) => x.type === "ceu_shortfall")).toBe(true);
    }
  });

  it("respects the ceu_deadline_alerts preference", () => {
    const r = computeReminders(
      ctx({ certs: [{ id: "c1", certType: "CADC", expiration: iso(45), status: "active", ceuMet: false }], prefs: { renewalReminders: true, ceuDeadlineAlerts: false } }),
    );
    expect(r.some((x) => x.type === "ceu_shortfall")).toBe(false);
  });
});

describe("document request nudges", () => {
  it("fires for requests older than 7 days", () => {
    const r = computeReminders(ctx({ openDocRequests: [{ id: "d1", documentType: "Transcript", createdAt: iso(-10) }] }));
    expect(r.some((x) => x.type === "doc_request")).toBe(true);
  });

  it("stays quiet for fresh requests", () => {
    const r = computeReminders(ctx({ openDocRequests: [{ id: "d1", documentType: "Transcript", createdAt: iso(-2) }] }));
    expect(r.some((x) => x.type === "doc_request")).toBe(false);
  });
});

describe("task reminders", () => {
  it("fires for a visible task due soon", () => {
    const r = computeReminders(ctx({ tasks: [{ id: "t1", title: "Sign form", dueDate: iso(2), status: "open", visibleToMember: true }] }));
    const t = r.find((x) => x.type === "task_due");
    expect(t?.dedupeKey).toBe(`task:t1:${iso(2)}`);
  });

  it("ignores hidden tasks", () => {
    const r = computeReminders(ctx({ tasks: [{ id: "t1", title: "Internal", dueDate: iso(1), status: "open", visibleToMember: false }] }));
    expect(r.some((x) => x.type === "task_due")).toBe(false);
  });

  it("ignores done/cancelled and far-future tasks", () => {
    const r = computeReminders(
      ctx({
        tasks: [
          { id: "t1", title: "Done", dueDate: iso(1), status: "done", visibleToMember: true },
          { id: "t2", title: "Later", dueDate: iso(30), status: "open", visibleToMember: true },
        ],
      }),
    );
    expect(r.some((x) => x.type === "task_due")).toBe(false);
  });

  it("fires for overdue tasks", () => {
    const r = computeReminders(ctx({ tasks: [{ id: "t1", title: "Late", dueDate: iso(-3), status: "in_progress", visibleToMember: true }] }));
    expect(r.some((x) => x.type === "task_due")).toBe(true);
  });
});
