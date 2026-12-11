import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

// cert_schedules staff actions that replaced the browser-side writes in
// components/admin/schedule-editor.tsx.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { createCertSchedule, updateCertSchedule, type ScheduleValues } from "@/app/(admin)/admin/schedules/actions";

const ID = "33333333-3333-4333-8333-333333333333";

const stored = {
  id: ID,
  credential_type: "CAC",
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  grace_period_days: 0,
  notes: "Entry level",
};
const seen: ScheduleValues = {
  renewal_cycle_months: 24,
  ceu_total_required: 40,
  ceu_ethics_required: 3,
  ceu_cultural_required: 3,
  grace_period_days: 0,
  notes: "Entry level",
};
const next: ScheduleValues = {
  renewal_cycle_months: 12,
  ceu_total_required: 20,
  ceu_ethics_required: 2,
  ceu_cultural_required: 2,
  grace_period_days: 30,
  notes: "  Annual  ",
};

function setup(opts: { user: { id: string } | null; callerRole: string | null; adminResult?: ResultFor }) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

/** update flow: select → the stored row, update → rows changed. */
const forUpdate = (current: unknown = stored, changed: unknown = [{ id: ID }]): ResultFor => (t, op) =>
  t === "cert_schedules" && op === "select"
    ? { data: current }
    : t === "cert_schedules" && op === "update"
      ? { data: changed }
      : { data: null };

/** create flow: select → existing credential types, insert → the new row. */
const forCreate = (existing: string[], inserted: { data?: unknown; error?: unknown } = { data: { id: ID } }): ResultFor => (t, op) =>
  t === "cert_schedules" && op === "select"
    ? { data: existing.map((credential_type) => ({ credential_type })) }
    : t === "cert_schedules" && op === "insert"
      ? inserted
      : { data: null };

const audits = () => adminRef.current!.callsFor("admin_audit_log", "insert").map((c) => c.payload as Record<string, any>);
const writes = () => [
  ...adminRef.current!.callsFor("cert_schedules", "update"),
  ...adminRef.current!.callsFor("cert_schedules", "insert"),
];

beforeEach(() => {
  revalidatePath.mockClear();
});

describe.each([
  ["updateCertSchedule", () => updateCertSchedule(ID, next, seen)],
  ["createCertSchedule", () => createCertSchedule("LISAC", next)],
])("%s — access control", (_name, call) => {
  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null, adminResult: forUpdate() });
    expect(await call()).toMatchObject({ ok: false, error: "unauthorized", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each(["member", null, "owner"])("forbids a caller whose role is %s — nothing is read or written", async (role) => {
    setup({ user: { id: "u1" }, callerRole: role, adminResult: forUpdate() });
    expect(await call()).toMatchObject({ ok: false, error: "forbidden", message: expect.any(String) });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe.each([
  ["updateCertSchedule", (v: unknown) => updateCertSchedule(ID, v as ScheduleValues, seen)],
  ["createCertSchedule", (v: unknown) => createCertSchedule("LISAC", v as ScheduleValues)],
])("%s — schedule rules", (_name, call) => {
  it.each([
    ["a zero-month cycle", { ...next, renewal_cycle_months: 0 }, "invalid_cycle"],
    ["a negative cycle", { ...next, renewal_cycle_months: -6 }, "invalid_number"],
    ["ethics + cultural above the total", { ...next, ceu_total_required: 5, ceu_ethics_required: 3, ceu_cultural_required: 3 }, "ceu_split_exceeds_total"],
    ["a fractional number", { ...next, ceu_total_required: 20.5 }, "invalid_number"],
    ["a numeric string", { ...next, grace_period_days: "30" }, "invalid_number"],
    ["NaN", { ...next, ceu_ethics_required: Number.NaN }, "invalid_number"],
    ["a negative grace period", { ...next, grace_period_days: -1 }, "invalid_number"],
    ["an absurd cycle", { ...next, renewal_cycle_months: 100000 }, "invalid_number"],
    ["a missing field", { renewal_cycle_months: 12 }, "invalid_number"],
    ["over-long notes", { ...next, notes: "x".repeat(1001) }, "notes_too_long"],
    ["non-string notes", { ...next, notes: 7 }, "bad_request"],
    ["no values at all", null, "bad_request"],
  ])("refuses %s before touching the database", async (_what, values, error) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate() });
    expect(await call(values)).toMatchObject({ ok: false, error, message: expect.any(String) });
    expect(serverRef.current!.calls).toHaveLength(0);
    expect(adminRef.current!.calls).toHaveLength(0);
  });
});

describe("updateCertSchedule", () => {
  it("rejects an id that is not a uuid", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate() });
    expect(await updateCertSchedule("nope", next, seen)).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("returns not_found for an unknown schedule", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate(null) });
    expect(await updateCertSchedule(ID, next, seen)).toMatchObject({ ok: false, error: "not_found" });
    expect(writes()).toHaveLength(0);
  });

  it("admin: saves the normalized values, audits old → new, revalidates admin + member pages", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate() });
    expect(await updateCertSchedule(ID, next, seen)).toEqual({ ok: true, id: ID });

    const upd = adminRef.current!.callsFor("cert_schedules", "update")[0];
    const saved = { ...next, notes: "Annual" };
    expect(upd.payload).toEqual(saved);
    // credential_type is not editable.
    expect(upd.payload).not.toHaveProperty("credential_type");
    // Compare-and-set on the rules that were read.
    expect(upd.filters).toEqual([
      { col: "id", val: ID },
      { col: "renewal_cycle_months", val: 24 },
      { col: "ceu_total_required", val: 40 },
      { col: "ceu_ethics_required", val: 3 },
      { col: "ceu_cultural_required", val: 3 },
      { col: "grace_period_days", val: 0 },
    ]);
    expect(audits()).toEqual([
      {
        admin_id: "a1",
        action: "cert_schedule_updated",
        target_table: "cert_schedules",
        target_id: ID,
        details: { credential_type: "CAC", ...saved, previous: seen },
      },
    ]);
    for (const path of ["/admin/schedules", "/admin/compliance", "/account", "/account/ceus", "/account/renewals"]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("accepts ethics + cultural exactly equal to the total", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate() });
    const edge = { ...next, ceu_total_required: 4, ceu_ethics_required: 2, ceu_cultural_required: 2 };
    expect(await updateCertSchedule(ID, edge, seen)).toEqual({ ok: true, id: ID });
  });

  it("blank notes are stored as null", async () => {
    setup({ user: { id: "a1" }, callerRole: "superadmin", adminResult: forUpdate() });
    expect(await updateCertSchedule(ID, { ...next, notes: "   " }, seen)).toEqual({ ok: true, id: ID });
    expect(adminRef.current!.callsFor("cert_schedules", "update")[0].payload).toMatchObject({ notes: null });
  });

  it("refuses the save when the schedule changed since the editor loaded it (already_decided)", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate({ ...stored, ceu_total_required: 30 }) });
    const res = await updateCertSchedule(ID, next, seen);
    expect(res).toMatchObject({ ok: false, error: "already_decided", message: expect.stringContaining("CAC") });
    expect(writes()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("also notices a change that only touched the notes", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate({ ...stored, notes: "Rewritten" }) });
    expect(await updateCertSchedule(ID, next, seen)).toMatchObject({ ok: false, error: "already_decided" });
    expect(writes()).toHaveLength(0);
  });

  it("already_decided when the compare-and-set matches no row", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forUpdate(stored, []) });
    expect(await updateCertSchedule(ID, next, seen)).toMatchObject({ ok: false, error: "already_decided" });
    expect(audits()).toHaveLength(0);
  });

  it("surfaces a failed write and does not audit", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (t, op) => (op === "update" ? { error: { message: "db down" } } : forUpdate()(t, op)),
    });
    expect(await updateCertSchedule(ID, next, seen)).toMatchObject({
      ok: false,
      error: "update_failed",
      message: expect.stringContaining("db down"),
    });
    expect(audits()).toHaveLength(0);
  });
});

describe("createCertSchedule", () => {
  it("requires a credential type of sane length", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forCreate([]) });
    expect(await createCertSchedule("   ", next)).toMatchObject({ ok: false, error: "credential_required" });
    expect(await createCertSchedule("X".repeat(41), next)).toMatchObject({ ok: false, error: "credential_too_long" });
    // @ts-expect-error deliberately not a string
    expect(await createCertSchedule(null, next)).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("admin: adds the schedule, audits it with the new id, revalidates", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forCreate(["CAC", "CADAC"]) });
    expect(await createCertSchedule("  LISAC ", next)).toEqual({ ok: true, id: ID });

    const row = { credential_type: "LISAC", ...next, notes: "Annual" };
    expect(adminRef.current!.callsFor("cert_schedules", "insert")[0].payload).toEqual(row);
    expect(audits()).toEqual([
      { admin_id: "a1", action: "cert_schedule_created", target_table: "cert_schedules", target_id: ID, details: row },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/schedules");
    expect(revalidatePath).toHaveBeenCalledWith("/account/renewals");
  });

  it("accepts ethics + cultural exactly equal to the total, and a 1-month cycle", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forCreate([]) });
    const edge = { ...next, renewal_cycle_months: 1, ceu_total_required: 4, ceu_ethics_required: 2, ceu_cultural_required: 2 };
    expect(await createCertSchedule("LISAC", edge)).toEqual({ ok: true, id: ID });
  });

  it.each(["CAC", "cac", " Cac "])("refuses a duplicate credential (%j) without inserting", async (credential) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: forCreate(["CAC", "CADAC"]) });
    const res = await createCertSchedule(credential, next);
    expect(res).toMatchObject({ ok: false, error: "duplicate_credential", message: expect.stringContaining("already has a schedule") });
    expect(writes()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("maps a unique-violation race to duplicate_credential", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: forCreate([], { error: { code: "23505", message: "duplicate key value" } }),
    });
    expect(await createCertSchedule("LISAC", next)).toMatchObject({ ok: false, error: "duplicate_credential" });
    expect(audits()).toHaveLength(0);
  });

  it("surfaces any other insert failure and does not audit", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: forCreate([], { error: { message: "db down" } }),
    });
    expect(await createCertSchedule("LISAC", next)).toMatchObject({
      ok: false,
      error: "insert_failed",
      message: expect.stringContaining("db down"),
    });
    expect(audits()).toHaveLength(0);
  });

  it("does not insert when the existing schedules cannot be read", async () => {
    setup({
      user: { id: "a1" },
      callerRole: "admin",
      adminResult: (t, op) => (t === "cert_schedules" && op === "select" ? { error: { message: "db down" } } : { data: null }),
    });
    expect(await createCertSchedule("LISAC", next)).toMatchObject({ ok: false, error: "load_failed" });
    expect(writes()).toHaveLength(0);
  });
});
