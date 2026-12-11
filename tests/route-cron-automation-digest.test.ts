// Daily automation digest cron: fail-closed auth, every run of the day counted
// (paged past 1,000), and only active superadmins emailed.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { makeQueryFake, page } from "./helpers/query-fake";

let fake: ReturnType<typeof makeQueryFake>;
const createSupabaseAdminClient = vi.fn(() => fake.client);
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseAdminClient: () => createSupabaseAdminClient(),
}));
const sendEmail = vi.fn(async (..._a: unknown[]) => true);
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));

import { GET } from "@/app/api/cron/automation-digest/route";

const req = (headers: Record<string, string> = {}) =>
  new Request("https://example.com/api/cron/automation-digest", { headers });
const AUTH = { authorization: "Bearer s3cret" };

const run = (i: number) => ({
  id: `r${i}`,
  created_at: new Date().toISOString(),
  workflow: "reminders",
  status: "auto_executed",
  summary: "Reminder sent",
});

function setup(runs: unknown[], admins: unknown[], opts: { runError?: boolean } = {}) {
  fake = makeQueryFake((q) => {
    if (q.table === "automation_runs") return opts.runError ? { error: { message: "db down" } } : { data: page(runs, q) };
    if (q.table === "profiles") return { data: admins };
    return { data: null };
  });
}

const ORIGINAL = process.env.CRON_SECRET;
beforeEach(() => {
  process.env.CRON_SECRET = "s3cret";
  sendEmail.mockClear();
  createSupabaseAdminClient.mockClear();
  setup([], []);
});
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL;
});

describe("cron automation-digest route", () => {
  it("503 (fail closed) when CRON_SECRET is unset — never touches the database", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req(AUTH));
    expect(res.status).toBe(503);
    expect(createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it.each([{}, { authorization: "Bearer wrong" }, { authorization: "s3cret" }])("401 for a missing or wrong bearer (%o)", async (headers) => {
    const res = await GET(req(headers as Record<string, string>));
    expect(res.status).toBe(401);
    expect(createSupabaseAdminClient).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("sends nothing when nothing ran", async () => {
    const res = await GET(req(AUTH));
    expect(await res.json()).toEqual({ ok: true, runs: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("counts every run of the day, not just the first 1,000", async () => {
    setup(Array.from({ length: 1750 }, (_, i) => run(i)), [{ email: "boss@example.org", account_status: "approved" }]);
    const body = await (await GET(req(AUTH))).json();
    expect(body.runs).toBe(1750);
    expect(body.counts.total).toBe(1750);
    expect(fake.on("automation_runs").map((q) => q.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("emails active superadmins only — a deactivated staff account gets nothing", async () => {
    setup([run(1)], [
      { email: "boss@example.org", account_status: "approved" },
      { email: "left@example.org", account_status: "deactivated" },
      { email: null, account_status: "approved" },
    ]);
    const body = await (await GET(req(AUTH))).json();
    expect(body).toMatchObject({ ok: true, runs: 1, recipients: 1, emailed: 1 });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((sendEmail.mock.calls[0][0] as { to: string }).to).toBe("boss@example.org");
  });

  it("500s without emailing when the runs cannot be read", async () => {
    setup([], [{ email: "boss@example.org", account_status: "approved" }], { runError: true });
    const res = await GET(req(AUTH));
    expect(res.status).toBe(500);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
