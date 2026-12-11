// Runner delivery + dedupe. We mock the email helper and feed the runner a
// chainable fake Supabase admin client whose `reminder_log` insert can be made
// to succeed (deliver) or return a unique-violation error (skip / dedupe).

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const sendEmail = vi.fn();
vi.mock("@/lib/email", () => ({
  sendEmail: (...args: unknown[]) => sendEmail(...args),
}));

import { runRemindersForMembers, runRemindersForAll } from "@/lib/reminders-runner";

// ── Fake admin client ──────────────────────────────────────────────────────
// The runner reads several tables via `.from(t).select(...).eq(...)...` chains
// (terminating in `maybeSingle()` or being awaited as a thenable) and writes
// via `.from(t).insert(...)`. We build a thenable query builder that ignores
// the filter calls and resolves to per-table canned rows, and we record every
// insert. `reminder_log` inserts return whatever `claimResult` yields.

type Rows = Record<string, unknown[]>;

interface FakeOptions {
  rows: Rows;
  // Called per reminder_log insert; return an error to simulate dedupe.
  claim: (call: number) => { error: unknown };
}

function makeFake(opts: FakeOptions) {
  const inserts: { table: string; payload: Record<string, unknown> }[] = [];
  const reads: { table: string; filters: [string, string, unknown][] }[] = [];
  let claimCalls = 0;

  function builder(table: string) {
    const filters: [string, string, unknown][] = [];
    let window: [number, number] | null = null;
    // `.eq` / `.in` on the columns the runner batches by are honoured, so a
    // multi-member test really exercises the per-member attribution.
    const KEYED = new Set(["id", "member_id", "dedupe_key"]);
    const matching = () =>
      (opts.rows[table] ?? []).filter((row) =>
        filters.every(([kind, col, val]) => {
          if (!KEYED.has(col)) return true;
          const cell = (row as Record<string, unknown>)[col];
          if (cell === undefined) return true; // canned row without the column: not filterable
          return kind === "in" ? (val as unknown[]).includes(cell) : cell === val;
        }),
      );
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "not", "order", "limit"]) chain[m] = () => chain;
    chain.eq = (col: string, val: unknown) => { filters.push(["eq", col, val]); return chain; };
    chain.in = (col: string, val: unknown) => { filters.push(["in", col, val]); return chain; };
    chain.range = (from: number, to: number) => { window = [from, to]; return chain; };
    // Single-row terminals: pick the first canned row (or null).
    chain.maybeSingle = async () => ({ data: matching()[0] ?? null, error: null });
    chain.single = chain.maybeSingle;
    // Awaiting the chain itself (e.g. multi-row select) resolves to the rows.
    chain.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) => {
      reads.push({ table, filters });
      const all = matching();
      return Promise.resolve({ data: window ? all.slice(window[0], window[1] + 1) : all, error: null }).then(resolve);
    };
    return chain;
  }

  const client = {
    from(table: string) {
      const b = builder(table);
      return {
        ...b,
        insert(payload: Record<string, unknown>) {
          inserts.push({ table, payload });
          if (table === "reminder_log") {
            return Promise.resolve(opts.claim(claimCalls++));
          }
          return Promise.resolve({ error: null });
        },
      };
    },
  };

  return { client: client as unknown as SupabaseClient, inserts, reads, getClaimCalls: () => claimCalls };
}

// One member with a single task due tomorrow → exactly one `task_due` reminder.
const TASK = { id: "t1", member_id: "m1", title: "Sign form", due_date: dayFromNow(1), status: "open", visible_to_member: true };
function dayFromNow(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

function rowsForOneTaskMember(email: string | null): Rows {
  return {
    profiles: [{ id: "m1", email, first_name: "Sam" }],
    notification_preferences: [{ member_id: "m1", renewal_reminders: true, ceu_deadline_alerts: true }],
    certifications: [],
    ceu_records: [],
    document_requests: [],
    member_tasks: [TASK],
    cert_schedules: [],
  };
}

beforeEach(() => {
  sendEmail.mockReset();
  sendEmail.mockResolvedValue(true);
  delete process.env.RESEND_API_KEY;
});

describe("runner — successful delivery", () => {
  it("claims the reminder, writes a portal message, and emails", async () => {
    sendEmail.mockResolvedValue(true);
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"]);

    expect(summary).toEqual({ membersProcessed: 1, remindersSent: 1, emailsSent: 1, membersSkipped: 0, stoppedEarly: false });

    const logInserts = inserts.filter((i) => i.table === "reminder_log");
    const msgInserts = inserts.filter((i) => i.table === "messages");
    expect(logInserts).toHaveLength(1);
    expect(msgInserts).toHaveLength(1);
    expect(logInserts[0].payload.reminder_type).toBe("task_due");
    expect(logInserts[0].payload.member_id).toBe("m1");
    expect(msgInserts[0].payload.member_id).toBe("m1");
    expect(msgInserts[0].payload.from_name).toBe("ABCAC");

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sam@example.com", subject: expect.any(String), html: expect.any(String) }),
    );
  });
});

describe("runner — dedupe (claim fails)", () => {
  it("skips the portal message and the email when the log insert errors", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      // Simulate UNIQUE violation (already sent).
      claim: () => ({ error: { code: "23505", message: "duplicate key value violates unique constraint" } }),
    });

    const summary = await runRemindersForMembers(client, ["m1"]);

    expect(summary).toEqual({ membersProcessed: 1, remindersSent: 0, emailsSent: 0, membersSkipped: 0, stoppedEarly: false });
    // The claim was attempted...
    expect(inserts.filter((i) => i.table === "reminder_log")).toHaveLength(1);
    // ...but nothing was delivered.
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("runner — email best-effort", () => {
  it("still records the reminder + writes the message when email is a no-op (RESEND unset → false)", async () => {
    sendEmail.mockResolvedValue(false); // mimics sendEmail with RESEND_API_KEY unset
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"]);

    // Reminder + portal message recorded; emailsSent stays 0; never throws.
    expect(summary).toEqual({ membersProcessed: 1, remindersSent: 1, emailsSent: 0, membersSkipped: 0, stoppedEarly: false });
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("delivers the portal message but skips email entirely when the member has no email", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember(null),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"]);

    expect(summary).toEqual({ membersProcessed: 1, remindersSent: 1, emailsSent: 0, membersSkipped: 0, stoppedEarly: false });
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("runner — sentBy provenance", () => {
  it("passes the admin id through to reminder_log.sent_by on a manual run", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });

    await runRemindersForMembers(client, ["m1"], "admin-123");

    const log = inserts.find((i) => i.table === "reminder_log");
    expect(log?.payload.sent_by).toBe("admin-123");
  });

  it("records null sent_by on a cron run (runRemindersForAll)", async () => {
    // collectMemberIds reads certifications/document_requests/member_tasks for
    // member ids; reuse the task member so exactly one reminder fires.
    const rows = rowsForOneTaskMember("sam@example.com");
    rows.member_tasks = [{ ...TASK }];
    const { client, inserts } = makeFake({ rows, claim: () => ({ error: null }) });

    const summary = await runRemindersForAll(client);

    expect(summary.membersProcessed).toBe(1);
    const log = inserts.find((i) => i.table === "reminder_log");
    expect(log?.payload.sent_by).toBeNull();
  });
});

describe("runner — reminder email content", () => {
  it("escapes free-text task titles in the HTML, keeps the subject as typed, adds a text part and a portal link", async () => {
    const saved = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example.org";
    try {
      const rows = rowsForOneTaskMember("sam@example.com");
      rows.member_tasks = [{ ...TASK, title: `Sign <b>form</b> & "return"` }];
      const { client } = makeFake({ rows, claim: () => ({ error: null }) });

      await runRemindersForMembers(client, ["m1"]);

      const mail = sendEmail.mock.calls[0][0] as { subject: string; html: string; text: string };
      expect(mail.subject).toContain(`"Sign <b>form</b> & "return""`);
      expect(mail.html).not.toContain("<b>form</b>");
      expect(mail.html).toContain("Sign &lt;b&gt;form&lt;/b&gt; &amp; &quot;return&quot;");
      expect(mail.html).toContain('href="https://portal.example.org/account"');
      expect(mail.text).toContain(`Sign <b>form</b> & "return"`);
      expect(mail.text).toContain("Hi Sam,");
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = saved;
    }
  });
});

// ── Scale, account status and preferences ──────────────────────────────────

function member(i: number, extra: Record<string, unknown> = {}) {
  return { id: `m${i}`, email: `m${i}@example.com`, first_name: `M${i}`, account_status: "approved", ...extra };
}
function taskFor(i: number, extra: Record<string, unknown> = {}) {
  return { id: `t${i}`, member_id: `m${i}`, title: `Task ${i}`, due_date: dayFromNow(1), status: "open", visible_to_member: true, ...extra };
}

describe("runner — account status", () => {
  it.each(["deactivated", "rejected", "pending"])("sends nothing to a %s account", async (status) => {
    const { client, inserts } = makeFake({
      rows: {
        profiles: [member(1, { account_status: status }), member(2)],
        member_tasks: [taskFor(1), taskFor(2)],
        cert_schedules: [],
      },
      claim: () => ({ error: null }),
    });
    const summary = await runRemindersForMembers(client, ["m1", "m2"]);
    expect(summary).toEqual({ membersProcessed: 1, remindersSent: 1, emailsSent: 1, membersSkipped: 1, stoppedEarly: false });
    expect(inserts.filter((i) => i.payload.member_id === "m1")).toHaveLength(0);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "m2@example.com" });
  });

  it("still reminds an approved account and a legacy account with no status", async () => {
    const { client } = makeFake({
      rows: { profiles: [member(1), member(2, { account_status: null })], member_tasks: [taskFor(1), taskFor(2)], cert_schedules: [] },
      claim: () => ({ error: null }),
    });
    const summary = await runRemindersForMembers(client, ["m1", "m2"]);
    expect(summary).toMatchObject({ membersProcessed: 2, remindersSent: 2, membersSkipped: 0 });
  });

  it("counts a member with no profile as skipped", async () => {
    const { client, inserts } = makeFake({ rows: { profiles: [], member_tasks: [taskFor(1)], cert_schedules: [] }, claim: () => ({ error: null }) });
    expect(await runRemindersForMembers(client, ["m1"])).toMatchObject({ membersProcessed: 0, membersSkipped: 1, remindersSent: 0 });
    expect(inserts).toHaveLength(0);
  });
});

describe("runner — notification preferences", () => {
  const cert = { id: "c1", member_id: "m1", cert_type: "CADAC", expiration_date: dayFromNow(20), status: "active" };

  it("honours renewal_reminders / ceu_deadline_alerts per member", async () => {
    const { client, inserts } = makeFake({
      rows: {
        profiles: [member(1), member(2)],
        notification_preferences: [{ member_id: "m1", renewal_reminders: false, ceu_deadline_alerts: false }],
        certifications: [cert, { ...cert, id: "c2", member_id: "m2" }],
        cert_schedules: [],
      },
      claim: () => ({ error: null }),
    });
    await runRemindersForMembers(client, ["m1", "m2"]);
    const logged = inserts.filter((i) => i.table === "reminder_log");
    // m1 opted out of both; m2 (no preferences row → defaults on) gets the renewal reminder.
    expect(logged.filter((i) => i.payload.member_id === "m1")).toHaveLength(0);
    expect(logged.filter((i) => i.payload.member_id === "m2").map((i) => i.payload.reminder_type)).toContain("renewal_30");
  });

  it("document-request and to-do reminders have no preference column, so they are still sent", async () => {
    const { client, inserts } = makeFake({
      rows: {
        profiles: [member(1)],
        notification_preferences: [{ member_id: "m1", renewal_reminders: false, ceu_deadline_alerts: false }],
        document_requests: [{ id: "d1", member_id: "m1", document_type: "Transcript", created_at: new Date(Date.now() - 10 * 86_400_000).toISOString() }],
        member_tasks: [taskFor(1)],
        cert_schedules: [],
      },
      claim: () => ({ error: null }),
    });
    await runRemindersForMembers(client, ["m1"]);
    expect(inserts.filter((i) => i.table === "reminder_log").map((i) => i.payload.reminder_type).sort()).toEqual(["doc_request", "task_due"]);
  });
});

describe("runner — batching, paging and the time budget", () => {
  const COUNT = 520;
  const manyRows = () => ({
    profiles: Array.from({ length: COUNT }, (_, i) => member(i)),
    member_tasks: Array.from({ length: COUNT }, (_, i) => taskFor(i)),
    cert_schedules: [],
  });

  it("loads ~500 members in batches (a handful of reads per batch, not per member) and keeps each member's own data", async () => {
    const { client, inserts, reads } = makeFake({ rows: manyRows(), claim: () => ({ error: null }) });
    const ids = Array.from({ length: COUNT }, (_, i) => `m${i}`);
    const summary = await runRemindersForMembers(client, ids);
    expect(summary).toEqual({ membersProcessed: COUNT, remindersSent: COUNT, emailsSent: COUNT, membersSkipped: 0, stoppedEarly: false });

    // 6 batches of ≤100 members: 6 data reads + 1 reminder_log lookup each, + 1 schedules read.
    expect(reads.length).toBeLessThanOrEqual(6 * 7 + 1);
    for (const read of reads.filter((r) => r.table === "profiles")) {
      const idFilter = read.filters.find(([kind, col]) => kind === "in" && col === "id");
      expect((idFilter?.[2] as unknown[]).length).toBeLessThanOrEqual(100);
    }
    // Each reminder went to the member who owns the task.
    for (const log of inserts.filter((i) => i.table === "reminder_log")) {
      const n = String(log.payload.member_id).slice(1);
      expect(String((log.payload.detail as { subject: string }).subject)).toContain(`"Task ${n}"`);
    }
  });

  it("skips reminders already in reminder_log without attempting a write", async () => {
    const rows = manyRows();
    const { client, inserts, getClaimCalls } = makeFake({
      rows: { ...rows, reminder_log: [{ dedupe_key: `task:t0:${dayFromNow(1)}` }] },
      claim: () => ({ error: null }),
    });
    const summary = await runRemindersForMembers(client, ["m0", "m1"]);
    expect(summary).toMatchObject({ membersProcessed: 2, remindersSent: 1 });
    expect(getClaimCalls()).toBe(1);
    expect(inserts.filter((i) => i.table === "reminder_log")[0].payload.member_id).toBe("m1");
  });

  it("de-duplicates repeated member ids", async () => {
    const { client } = makeFake({ rows: manyRows(), claim: () => ({ error: null }) });
    expect(await runRemindersForMembers(client, ["m1", "m1", "m1"])).toMatchObject({ membersProcessed: 1, remindersSent: 1 });
  });

  it("stops cleanly when the time budget runs out; unclaimed reminders stay for the next run", async () => {
    const { client, inserts } = makeFake({ rows: manyRows(), claim: () => ({ error: null }) });
    let clock = 0;
    // Every clock read advances 1 s: the 3-second budget allows only a couple of deliveries.
    const summary = await runRemindersForMembers(client, Array.from({ length: COUNT }, (_, i) => `m${i}`), null, {
      budgetMs: 3_000,
      now: () => (clock += 1_000),
    });
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.remindersSent).toBeGreaterThan(0);
    expect(summary.remindersSent).toBeLessThan(5);
    // Exactly as many claims as deliveries — nothing was claimed and then dropped.
    expect(inserts.filter((i) => i.table === "reminder_log")).toHaveLength(summary.remindersSent);
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(summary.remindersSent);
  });

  it("runRemindersForAll pages the member scan past 1,000 rows", async () => {
    const total = 1205;
    const { client, reads } = makeFake({
      rows: {
        profiles: Array.from({ length: total }, (_, i) => member(i)),
        certifications: [],
        member_tasks: Array.from({ length: total }, (_, i) => taskFor(i, { due_date: dayFromNow(30) })), // nothing due
        cert_schedules: [],
      },
      claim: () => ({ error: null }),
    });
    const summary = await runRemindersForAll(client);
    expect(summary).toMatchObject({ membersProcessed: total, remindersSent: 0, membersSkipped: 0 });
    // The un-keyed member_tasks scan needed two pages.
    expect(reads.filter((r) => r.table === "member_tasks" && !r.filters.some(([, col]) => col === "member_id")).length).toBe(2);
  });
});
