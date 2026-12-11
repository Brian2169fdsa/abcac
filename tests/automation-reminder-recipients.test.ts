// Who the daily reminders cron runs for: every member with an active
// certification, an open document request or an open task — read past the
// 1,000-row page cap — minus deactivated accounts.

import { describe, it, expect } from "vitest";
import { makeQueryFake, callArgs, page } from "./helpers/query-fake";
import { collectReminderMemberIds } from "@/lib/automation/reminder-recipients";
import { fetchAllRows, SWEEP_PAGE_SIZE } from "@/lib/automation/paging";
import { deactivatedMemberIds, isMemberDeactivated } from "@/lib/automation/member-status";

const certRows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, member_id: `m${i}` }));

describe("fetchAllRows", () => {
  it("keeps reading until a short page, so nothing past row 1,000 is dropped", async () => {
    const rows = Array.from({ length: 2005 }, (_, i) => ({ id: i }));
    const windows: [number, number][] = [];
    const out = await fetchAllRows<{ id: number }>(async (from, to) => {
      windows.push([from, to]);
      return { data: rows.slice(from, to + 1) };
    });
    expect(out).toHaveLength(2005);
    expect(windows).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
    expect(SWEEP_PAGE_SIZE).toBe(1000);
  });

  it("stops after one request when the first page is short", async () => {
    let calls = 0;
    const out = await fetchAllRows(async () => {
      calls++;
      return { data: [{ id: 1 }] };
    });
    expect(out).toHaveLength(1);
    expect(calls).toBe(1);
  });

  it("throws when a page fails — a partial scan is never treated as complete", async () => {
    await expect(
      fetchAllRows(async (from) =>
        from === 0 ? { data: Array.from({ length: 1000 }, (_, i) => ({ id: i })) } : { data: null, error: { message: "boom" } },
      ),
    ).rejects.toThrow("boom");
  });
});

describe("member account status helpers", () => {
  it("isMemberDeactivated is true only for account_status = deactivated", async () => {
    const fake = (status: string | null) =>
      makeQueryFake(() => ({ data: status === null ? null : { id: "m1", account_status: status } })).client;
    expect(await isMemberDeactivated(fake("deactivated"), "m1")).toBe(true);
    expect(await isMemberDeactivated(fake("approved"), "m1")).toBe(false);
    expect(await isMemberDeactivated(fake("pending"), "m1")).toBe(false);
    expect(await isMemberDeactivated(fake(null), "m1")).toBe(false);
    expect(await isMemberDeactivated(fake("deactivated"), null)).toBe(false);
  });

  it("deactivatedMemberIds asks in chunks and never trusts an unfiltered result", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `m${i}`);
    const f = makeQueryFake(() => ({
      // A result that ignores the status filter must not mark everyone deactivated.
      data: [
        { id: "m3", account_status: "deactivated" },
        { id: "m4", account_status: "approved" },
      ],
    }));
    const out = await deactivatedMemberIds(f.client, [...ids, null, "m3"]);
    expect(Array.from(out)).toEqual(["m3"]);
    const reads = f.on("profiles");
    expect(reads).toHaveLength(3); // 200 + 200 + 50
    expect((callArgs(reads[0], "in")?.[1] as string[]).length).toBe(200);
    expect(callArgs(reads[0], "eq", "account_status")).toEqual(["account_status", "deactivated"]);
  });
});

describe("collectReminderMemberIds", () => {
  it("includes members beyond the first 1,000 active certifications", async () => {
    const certs = certRows(2300);
    const f = makeQueryFake((q) => {
      if (q.table === "certifications") return { data: page(certs, q) };
      if (q.table === "profiles") return { data: [] };
      return { data: [] };
    });
    const ids = await collectReminderMemberIds(f.client);
    expect(ids).toHaveLength(2300);
    expect(ids).toContain("m2299");
    expect(f.on("certifications").map((q) => q.range)).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it("merges certifications, open document requests and open tasks without duplicates", async () => {
    const f = makeQueryFake((q) => {
      if (q.table === "certifications") return { data: [{ id: "c1", member_id: "m1" }] };
      if (q.table === "document_requests") return { data: [{ id: "d1", member_id: "m2" }, { id: "d2", member_id: "m1" }] };
      if (q.table === "member_tasks") return { data: [{ id: "t1", member_id: "m3" }, { id: "t2", member_id: null }] };
      return { data: [] };
    });
    expect((await collectReminderMemberIds(f.client)).sort()).toEqual(["m1", "m2", "m3"]);
    // Same scope the reminder engine uses.
    expect(callArgs(f.on("certifications")[0], "eq", "status")).toEqual(["status", "active"]);
    expect(callArgs(f.on("document_requests")[0], "eq", "status")).toEqual(["status", "open"]);
    expect(callArgs(f.on("member_tasks")[0], "not")).toEqual(["status", "in", '("done","cancelled")']);
  });

  it("leaves out deactivated accounts", async () => {
    const f = makeQueryFake((q) => {
      if (q.table === "certifications") return { data: [{ id: "c1", member_id: "m1" }, { id: "c2", member_id: "m2" }] };
      if (q.table === "member_tasks") return { data: [{ id: "t1", member_id: "m3" }] };
      if (q.table === "profiles") return { data: [{ id: "m2", account_status: "deactivated" }] };
      return { data: [] };
    });
    expect((await collectReminderMemberIds(f.client)).sort()).toEqual(["m1", "m3"]);
  });

  it("fails loudly (no reminders from a partial list) when a scan errors", async () => {
    const f = makeQueryFake((q) => (q.table === "document_requests" ? { error: { message: "db down" } } : { data: [] }));
    await expect(collectReminderMemberIds(f.client)).rejects.toThrow("db down");
  });
});
