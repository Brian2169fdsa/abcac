// Member notifications for the three status-change events that nothing fanned
// out, and the rule that each event produces exactly one notification.

import { describe, it, expect, vi } from "vitest";
import {
  applicationStatusNotification,
  ceuDecisionNotification,
  ceuLabel,
  ensureNotification,
  examRegistrationNotification,
  NOTIFICATION_DEDUPE_WINDOW_MS,
} from "@/lib/notification-events";
import { CATEGORY_META } from "@/lib/notifications";

const MEMBER = "11111111-1111-1111-1111-111111111111";

describe("application status notifications", () => {
  it("tells the member about a decision and about the start of review", () => {
    for (const status of ["approved", "rejected", "under_review"]) {
      const row = applicationStatusNotification(status, { member_id: MEMBER, app_type: "initial" });
      expect(row?.member_id).toBe(MEMBER);
      expect(row?.category).toBe("application");
      expect(row?.link).toBe("/account/applications");
      expect(row?.title).toContain("initial");
    }
  });

  it("says nothing for the state the member created, or an unknown one", () => {
    expect(applicationStatusNotification("submitted", { member_id: MEMBER })).toBeNull();
    expect(applicationStatusNotification("draft", { member_id: MEMBER })).toBeNull();
    expect(applicationStatusNotification(null, { member_id: MEMBER })).toBeNull();
  });

  it("says nothing when there is no member to tell", () => {
    expect(applicationStatusNotification("approved", { member_id: null })).toBeNull();
    expect(applicationStatusNotification("approved", { member_id: "  " })).toBeNull();
  });

  it("falls back to a generic label rather than an empty one", () => {
    expect(applicationStatusNotification("approved", { member_id: MEMBER, app_type: "  " })?.title)
      .toBe("Application approved: certification");
  });
});

describe("CEU decision notifications", () => {
  it("labels the hours the member submitted", () => {
    expect(ceuLabel({ course_name: "Ethics in Practice", hours: 3 })).toBe("Ethics in Practice (3 hrs)");
    expect(ceuLabel({ course_name: "Ethics in Practice" })).toBe("Ethics in Practice");
    expect(ceuLabel({ hours: "2" })).toBe("2 CEU hours");
    expect(ceuLabel({})).toBe("CEU record");
  });

  it("notifies on approve and reject, and carries the reviewer's reason", () => {
    const approved = ceuDecisionNotification("approved", { member_id: MEMBER, course_name: "Ethics", hours: 3 });
    expect(approved?.title).toBe("CEUs approved: Ethics (3 hrs)");
    expect(approved?.category).toBe("certification");
    expect(approved?.link).toBe("/account/ceus");

    const rejected = ceuDecisionNotification("rejected", { member_id: MEMBER, course_name: "Ethics" }, "No certificate attached");
    expect(rejected?.title).toBe("CEUs not accepted: Ethics");
    expect(rejected?.body).toBe("No certificate attached");
  });

  it("says nothing when staff reopen a record or there is no member", () => {
    expect(ceuDecisionNotification("pending", { member_id: MEMBER, course_name: "Ethics" })).toBeNull();
    expect(ceuDecisionNotification("approved", { member_id: null })).toBeNull();
  });
});

describe("exam registration notifications", () => {
  it("covers every status the testing action can set", () => {
    for (const status of ["pre_registered", "processing", "on_hold", "cancelled"]) {
      const row = examRegistrationNotification(status, { member_id: MEMBER, exam_code: "ADC" });
      expect(row?.link).toBe("/account/testing");
      expect(row?.title.length).toBeGreaterThan(0);
    }
    expect(examRegistrationNotification("paid", { member_id: MEMBER })).toBeNull();
  });

  it("keeps the pre-registration title the old code path used, so one is never doubled", () => {
    expect(examRegistrationNotification("pre_registered", { member_id: MEMBER, exam_code: "ADC" })?.title)
      .toBe("Your exam pre-registration is complete");
  });

  it("uses the staff note as the body where there is one", () => {
    expect(examRegistrationNotification("on_hold", { member_id: MEMBER }, "We need your ID")?.body).toBe("We need your ID");
    expect(examRegistrationNotification("on_hold", { member_id: MEMBER }, "   ")?.body).toContain("additional information");
  });
});

describe("every category used is one migration 034 allows", () => {
  it("has a known category and a link", () => {
    const rows = [
      applicationStatusNotification("approved", { member_id: MEMBER }),
      ceuDecisionNotification("approved", { member_id: MEMBER }),
      examRegistrationNotification("pre_registered", { member_id: MEMBER }),
    ];
    for (const row of rows) {
      expect(row).not.toBeNull();
      expect(Object.keys(CATEGORY_META)).toContain(row!.category);
      expect(row!.link.startsWith("/account/")).toBe(true);
    }
  });
});

// ── ensureNotification ─────────────────────────────────────────────────────

type Existing = { id: string } | null;

function fakeClient(opts: { existing?: Existing; insertError?: unknown; selectThrows?: boolean } = {}) {
  const calls: { table: string; op: string; payload?: unknown; filters: Record<string, unknown> }[] = [];
  const client = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, value: unknown) => {
          filters[col] = value;
          return chain;
        },
        gte: (col: string, value: unknown) => {
          filters[col] = value;
          return chain;
        },
        limit: () => chain,
        maybeSingle: async () => {
          calls.push({ table, op: "select", filters });
          if (opts.selectThrows) throw new Error("network down");
          return { data: opts.existing ?? null, error: null };
        },
        insert: async (payload: unknown) => {
          calls.push({ table, op: "insert", payload, filters });
          return { error: opts.insertError ?? null };
        },
      };
      return chain;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: client as any, calls };
}

const ROW = {
  member_id: MEMBER,
  category: "certification" as const,
  title: "CEUs approved: Ethics (3 hrs)",
  body: null,
  link: "/account/ceus",
};

describe("ensureNotification", () => {
  it("inserts when there is nothing there", async () => {
    const { client, calls } = fakeClient();
    expect(await ensureNotification(client, ROW, "test")).toEqual({ notified: true });
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
    expect(calls[1].payload).toEqual(ROW);
  });

  it("does not write a second notification for the same event", async () => {
    const { client, calls } = fakeClient({ existing: { id: "n1" } });
    expect(await ensureNotification(client, ROW, "test")).toEqual({ notified: true });
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(0);
  });

  it("looks only inside the dedupe window, matched on member and title", async () => {
    const now = new Date("2026-12-12T18:00:00Z");
    const { client, calls } = fakeClient({ existing: { id: "n1" } });
    await ensureNotification(client, ROW, "test", now);
    const select = calls.find((c) => c.op === "select")!;
    expect(select.filters.member_id).toBe(MEMBER);
    expect(select.filters.title).toBe(ROW.title);
    expect(select.filters.created_at).toBe(new Date(now.getTime() - NOTIFICATION_DEDUPE_WINDOW_MS).toISOString());
  });

  it("does nothing at all for an event that notifies no one", async () => {
    const { client, calls } = fakeClient();
    expect(await ensureNotification(client, null, "test")).toEqual({ notified: false });
    expect(calls).toHaveLength(0);
  });

  it("never throws into the caller — the decision has already been saved", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const insertFailed = fakeClient({ insertError: { code: "42501", message: "permission denied" } });
    const failed = await ensureNotification(insertFailed.client, ROW, "test");
    expect(failed.notified).toBe(false);
    expect(failed.error).toContain("permission denied");

    const threw = fakeClient({ selectThrows: true });
    expect((await ensureNotification(threw.client, ROW, "test")).notified).toBe(false);
    spy.mockRestore();
  });
});
