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
import type { ReminderSendConfig } from "@/lib/reminder-policy";

/** Explicit configs: the runner's own default is dry-run, tested separately. */
const LIVE: ReminderSendConfig = { mode: "live", allowlist: [], dailyCap: 25, emailConfigured: true };
const DRY: ReminderSendConfig = { mode: "dry_run", allowlist: [], dailyCap: 25, emailConfigured: true };
function testMode(allowlist: string[], dailyCap = 25): ReminderSendConfig {
  return { mode: "test", allowlist, dailyCap, emailConfigured: true };
}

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
  // Error for the daily-cap count read on reminder_log (default: none).
  countError?: unknown;
}

function makeFake(opts: FakeOptions) {
  const inserts: { table: string; payload: Record<string, unknown> }[] = [];
  let claimCalls = 0;

  function builder(table: string) {
    // reminder_log is only ever READ for the daily-cap count.
    const result =
      table === "reminder_log"
        ? { data: [], error: opts.countError ?? null, count: 0 }
        : { data: opts.rows[table] ?? [], error: null, count: 0 };
    const chain: Record<string, unknown> = {};
    // Filter/selector methods just return the chain so calls compose.
    for (const m of ["select", "eq", "not", "in", "order", "limit", "gte", "neq"]) {
      chain[m] = () => chain;
    }
    // Single-row terminals: pick the first canned row (or null).
    chain.maybeSingle = async () => ({ data: (opts.rows[table] ?? [])[0] ?? null, error: null });
    chain.single = chain.maybeSingle;
    // Awaiting the chain itself (e.g. multi-row select) resolves to the rows.
    chain.then = (resolve: (v: typeof result) => unknown) => Promise.resolve(result).then(resolve);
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

  return { client: client as unknown as SupabaseClient, inserts, getClaimCalls: () => claimCalls };
}

// One member with a single task due tomorrow → exactly one `task_due` reminder.
const TASK = { id: "t1", title: "Sign form", due_date: dayFromNow(1), status: "open", visible_to_member: true };
function dayFromNow(n: number): string {
  return new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
}

function rowsForOneTaskMember(email: string | null): Rows {
  return {
    profiles: [{ id: "m1", email, first_name: "Sam" }],
    notification_preferences: [{ renewal_reminders: true, ceu_deadline_alerts: true }],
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

    const summary = await runRemindersForMembers(client, ["m1"], null, LIVE);

    expect(summary).toEqual({
      membersProcessed: 1, remindersSent: 1, emailsSent: 1, mode: "live", recordedOnly: 0, capped: false,
    });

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

    const summary = await runRemindersForMembers(client, ["m1"], null, LIVE);

    expect(summary).toEqual({
      membersProcessed: 1, remindersSent: 0, emailsSent: 0, mode: "live", recordedOnly: 0, capped: false,
    });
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

    const summary = await runRemindersForMembers(client, ["m1"], null, LIVE);

    // Reminder + portal message recorded; emailsSent stays 0; never throws.
    expect(summary).toEqual({
      membersProcessed: 1, remindersSent: 1, emailsSent: 0, mode: "live", recordedOnly: 0, capped: false,
    });
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("delivers the portal message but skips email entirely when the member has no email", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember(null),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"], null, LIVE);

    expect(summary).toEqual({
      membersProcessed: 1, remindersSent: 1, emailsSent: 0, mode: "live", recordedOnly: 0, capped: false,
    });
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

    await runRemindersForMembers(client, ["m1"], "admin-123", LIVE);

    const log = inserts.find((i) => i.table === "reminder_log");
    expect(log?.payload.sent_by).toBe("admin-123");
  });

  it("records null sent_by on a cron run (runRemindersForAll)", async () => {
    // collectMemberIds reads certifications/document_requests/member_tasks for
    // member ids; reuse the task member so exactly one reminder fires.
    const rows = rowsForOneTaskMember("sam@example.com");
    rows.member_tasks = [{ member_id: "m1", ...TASK }];
    const { client, inserts } = makeFake({ rows, claim: () => ({ error: null }) });

    const summary = await runRemindersForAll(client);

    expect(summary.membersProcessed).toBe(1);
    const log = inserts.find((i) => i.table === "reminder_log");
    expect(log?.payload.sent_by).toBeNull();
  });
});

// ── The three safety rules ─────────────────────────────────────────────────
// February 2026: an automated run put 122 emails into ~25 mailboxes. Production
// holds 260 certifications across 288 profiles, so these are the tests that say
// a repeat cannot happen.

describe("runner — default mode reaches no one", () => {
  it("sends nothing at all with no REMINDER_SEND_MODE set", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });

    // No config argument: the runner reads the environment, where nothing is set.
    const summary = await runRemindersForMembers(client, ["m1"]);

    expect(summary.mode).toBe("dry_run");
    expect(summary.remindersSent).toBe(0);
    expect(summary.recordedOnly).toBe(1);
    expect(sendEmail).not.toHaveBeenCalled();
    // Nothing a member can see was written...
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(0);
    // ...but what WOULD have been sent is recorded, under its own key, so the
    // real send is still possible afterwards.
    const log = inserts.find((i) => i.table === "reminder_log");
    expect(log?.payload.mode).toBe("dry_run");
    expect(log?.payload.channel).toBe("none");
    expect(String(log?.payload.dedupe_key)).toMatch(/^dryrun:task:t1:/);
  });

  it("an unrecognized mode falls back to dry run rather than sending", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });
    const summary = await runRemindersForMembers(client, ["m1"], null, {
      mode: "dry_run", allowlist: [], dailyCap: 25, emailConfigured: true, downgradedFrom: "test",
    });
    expect(summary.remindersSent).toBe(0);
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("runner — test mode cannot reach an address that is not allowlisted", () => {
  it("records, and sends nothing, for a member who is not on the list", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("real.member@example.org"),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"], null, testMode(["qa@abcac.org"]));

    expect(summary).toMatchObject({ mode: "test", remindersSent: 0, recordedOnly: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(0);
  });

  it("delivers to an allowlisted address, matched case-insensitively", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("QA@abcac.org"),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"], null, testMode(["qa@abcac.org"]));

    expect(summary).toMatchObject({ mode: "test", remindersSent: 1 });
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "qa@abcac.org" }));
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(1);
    expect(inserts.find((i) => i.table === "reminder_log")?.payload.mode).toBe("test");
  });
});

describe("runner — daily cap", () => {
  it("stops before the first send when the cap is zero, claiming nothing", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
    });

    const summary = await runRemindersForMembers(client, ["m1"], null, { ...LIVE, dailyCap: 0 });

    expect(summary).toMatchObject({ remindersSent: 0, capped: true });
    expect(sendEmail).not.toHaveBeenCalled();
    // Nothing claimed → the reminder is still due on the next run.
    expect(inserts.filter((i) => i.table === "reminder_log")).toHaveLength(0);
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(0);
  });

  it("stops the whole run, not just the member it reached the cap on", async () => {
    const rows = rowsForOneTaskMember("sam@example.com");
    const { client, inserts } = makeFake({ rows, claim: () => ({ error: null }) });

    const summary = await runRemindersForMembers(client, ["m1", "m2", "m3"], null, { ...LIVE, dailyCap: 1 });

    expect(summary.remindersSent).toBe(1);
    expect(summary.capped).toBe(true);
    expect(inserts.filter((i) => i.table === "messages")).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("delivers nothing when the cap count cannot be read (fails closed)", async () => {
    const { client, inserts } = makeFake({
      rows: rowsForOneTaskMember("sam@example.com"),
      claim: () => ({ error: null }),
      // reminder_log is not readable — e.g. migration 065 has not been applied,
      // so the `mode` column the count filters on does not exist yet.
      countError: { message: 'column "mode" does not exist' },
    });

    const summary = await runRemindersForMembers(client, ["m1"], null, LIVE);

    expect(summary).toMatchObject({ remindersSent: 0, capped: true, membersProcessed: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });
});
