// Member notifications for the three status-change events that nothing fanned
// out, and the rule that each event produces exactly one notification.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { blankComments } from "./helpers/supabase-queries";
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

function fakeClient(
  opts: { existing?: Existing; insertError?: unknown; selectThrows?: boolean; selectError?: unknown } = {},
) {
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
          // A FAILED select resolves as `{ data: null, error }` — it does not
          // throw and it does not return []. That is the whole shape under
          // test, so `data` stays null whenever an error is supplied.
          if (opts.selectError) return { data: null, error: opts.selectError };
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
    expect(await ensureNotification(client, ROW, "test")).toEqual({ notified: true, dedupeChecked: true });
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
    expect(calls[1].payload).toEqual(ROW);
  });

  it("does not write a second notification for the same event", async () => {
    const { client, calls } = fakeClient({ existing: { id: "n1" } });
    expect(await ensureNotification(client, ROW, "test")).toEqual({ notified: true, dedupeChecked: true });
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
    // dedupeChecked is false because nothing was looked up — there was no
    // event to deduplicate. `notified: false` is what callers read.
    expect(await ensureNotification(client, null, "test")).toEqual({ notified: false, dedupeChecked: false });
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

// ---------------------------------------------------------------------------
// The dedupe read's own error.
//
// This function is the ONE implementation of "each event produces exactly one
// notification". Its check used to discard the read's error:
//
//     const { data: existing } = await sb.from("notifications")...
//
// supabase-js resolves a failed query instead of throwing, so a failed read
// arrived as `data: null` — the same shape as "no such notification" — and the
// enclosing try/catch never saw it either. The function inserted, and the
// member was told twice. The check meant to prevent a duplicate was the thing
// producing it.
//
// The fix does NOT refuse to notify. The two failure modes are not equal: a
// member told twice is an annoyance; a member never told their application was
// approved is the portal failing at its job, and the decision itself is
// already written to its own table by the time this runs. So the insert still
// happens, and the RESULT stops implying the rule was enforced.
// ---------------------------------------------------------------------------

describe("ensureNotification \u2014 when the dedupe read does not answer", () => {
  const READ_FAILED = { code: "57014", message: "canceling statement due to statement timeout" };

  it("still tells the member, rather than losing the notification", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, calls } = fakeClient({ selectError: READ_FAILED });
    const result = await ensureNotification(client, ROW, "test");
    expect(result.notified).toBe(true);
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
    expect(calls.find((c) => c.op === "insert")!.payload).toEqual(ROW);
    spy.mockRestore();
  });

  it("reports that the one-write rule was NOT enforced", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({ selectError: READ_FAILED });
    const result = await ensureNotification(client, ROW, "test");
    expect(result.dedupeChecked).toBe(false);
    expect(result.dedupeError).toBeTruthy();
    expect(result.dedupeError).toContain("statement timeout");
    spy.mockRestore();
  });

  it("keeps the failed dedupe read apart from a failed insert", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Read failed AND insert failed: both are reported, under their own keys,
    // and `notified` is false because nothing was written.
    const { client } = fakeClient({ selectError: READ_FAILED, insertError: { code: "42501", message: "permission denied" } });
    const result = await ensureNotification(client, ROW, "test");
    expect(result.notified).toBe(false);
    expect(result.dedupeChecked).toBe(false);
    expect(result.dedupeError).toContain("statement timeout");
    expect(result.error).toContain("permission denied");
    expect(result.error).not.toContain("statement timeout");
    spy.mockRestore();
  });

  it("logs the real reason under its own context, so the log says which read failed", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
    const { client } = fakeClient({ selectError: READ_FAILED });
    await ensureNotification(client, ROW, "approve-ceu");
    expect(lines.some((line) => line.includes("approve-ceu:dedupe-read"))).toBe(true);
    spy.mockRestore();
  });

  // ── the other direction ──────────────────────────────────────────────────
  //
  // Reporting a broken dedupe rule when it was not broken is as much a bug as
  // hiding a broken one. Every path where the read ANSWERED must say so.

  it("says the rule WAS enforced when the read answered and found nothing", async () => {
    const { client } = fakeClient();
    expect(await ensureNotification(client, ROW, "test")).toMatchObject({ notified: true, dedupeChecked: true });
    expect(await ensureNotification(client, ROW, "test")).not.toHaveProperty("dedupeError");
  });

  it("says the rule WAS enforced when the read answered and found the row", async () => {
    const { client } = fakeClient({ existing: { id: "n1" } });
    const result = await ensureNotification(client, ROW, "test");
    expect(result).toMatchObject({ notified: true, dedupeChecked: true });
    expect(result.dedupeError).toBeUndefined();
  });

  it("says the rule WAS enforced when the read answered and only the insert failed", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({ insertError: { code: "42501", message: "permission denied" } });
    const result = await ensureNotification(client, ROW, "test");
    expect(result.notified).toBe(false);
    expect(result.dedupeChecked).toBe(true);
    expect(result.dedupeError).toBeUndefined();
    spy.mockRestore();
  });

  it("a zero-row read is NOT a failed read \u2014 maybeSingle() sets data null, error null", async () => {
    // The trap this whole change is about: these two are the same `data: null`
    // and only the bound error tells them apart.
    const { client } = fakeClient({ existing: null });
    expect(await ensureNotification(client, ROW, "test")).toEqual({ notified: true, dedupeChecked: true });
  });

  it("every return path carries dedupeChecked \u2014 it is never left undefined", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const paths = [
      await ensureNotification(fakeClient().client, null, "test"),
      await ensureNotification(fakeClient().client, ROW, "test"),
      await ensureNotification(fakeClient({ existing: { id: "n1" } }).client, ROW, "test"),
      await ensureNotification(fakeClient({ insertError: { message: "x" } }).client, ROW, "test"),
      await ensureNotification(fakeClient({ selectError: READ_FAILED }).client, ROW, "test"),
      await ensureNotification(fakeClient({ selectError: READ_FAILED, insertError: { message: "x" } }).client, ROW, "test"),
      await ensureNotification(fakeClient({ selectThrows: true }).client, ROW, "test"),
    ];
    for (const path of paths) expect(typeof path.dedupeChecked).toBe("boolean");
    spy.mockRestore();
  });
});

describe("the source binds the dedupe read's error", () => {
  const source = blankComments(readFileSync("src/lib/notification-events.ts", "utf8"));

  it("no longer discards it", () => {
    expect(source).not.toContain("const { data: existing } = await sb");
  });

  it("binds it", () => {
    expect(source).toContain("const { data: existing, error: existingError } = await sb");
  });

  it("branches on it in code, not in a comment", () => {
    expect(source).toMatch(/if \(existingError\) \{/);
  });

  it("logs it under a context that names the read", () => {
    expect(source).toContain(":dedupe-read");
  });
});
