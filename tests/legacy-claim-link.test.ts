import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

import { linkLegacyRecord } from "@/app/(admin)/admin/approvals/link-legacy-record";

const MEMBER = "member-0001";
const RECORD = "legacy-0001";

function setup(opts: {
  user?: { id: string } | null;
  callerRole?: string | null;
  record?: { id: string; claimed_by: string | null } | null;
  readError?: unknown;
  updateError?: unknown;
  /** Rows the claim UPDATE reports back. `[]` means another account won it. */
  linkedRows?: unknown[];
}) {
  const user = opts.user === undefined ? { id: "admin-1" } : opts.user;
  serverRef.current = makeClient(user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole ?? "admin" } } : { data: null },
  );
  const adminResult: ResultFor = (table, op) => {
    if (table === "legacy_members" && op === "select") {
      return { data: opts.record === undefined ? { id: RECORD, claimed_by: null } : opts.record, error: opts.readError };
    }
    if (table === "legacy_members" && op === "update") {
      return { data: opts.linkedRows ?? [{ id: RECORD }], error: opts.updateError };
    }
    return { data: null };
  };
  adminRef.current = makeClient(user, adminResult);
}

beforeEach(() => revalidatePath.mockClear());

describe("linkLegacyRecord — the staff claim link", () => {
  it("rejects missing arguments", async () => {
    setup({});
    expect(await linkLegacyRecord("", RECORD)).toEqual({ ok: false, error: "bad_request" });
    expect(await linkLegacyRecord(MEMBER, "")).toEqual({ ok: false, error: "bad_request" });
  });

  it("refuses a signed-out caller", async () => {
    setup({ user: null });
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: false, error: "unauthorized" });
  });

  it("refuses a non-admin caller", async () => {
    setup({ callerRole: "member" });
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: false, error: "forbidden" });
    // Nothing was written.
    expect(adminRef.current!.callsFor("legacy_members", "update")).toHaveLength(0);
  });

  it("links an unclaimed record to the member and refreshes both admin views", async () => {
    setup({});
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: true });
    const [update] = adminRef.current!.callsFor("legacy_members", "update");
    expect((update.payload as { claimed_by: string }).claimed_by).toBe(MEMBER);
    expect((update.payload as { claimed_at?: string }).claimed_at).toBeTruthy();
    // Only an unclaimed row is written, so two admins clicking at once cannot
    // overwrite each other.
    expect(update.filters).toEqual([
      { col: "id", val: RECORD },
      { col: "claimed_by", val: null },
    ]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/approvals");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/legacy");
  });

  it("will not steal a record that belongs to another account", async () => {
    setup({ record: { id: RECORD, claimed_by: "member-9999" } });
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: false, error: "already_claimed" });
    expect(adminRef.current!.callsFor("legacy_members", "update")).toHaveLength(0);
  });

  it("is idempotent for a record already linked to this member", async () => {
    setup({ record: { id: RECORD, claimed_by: MEMBER } });
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("legacy_members", "update")).toHaveLength(0);
  });

  it("reports a missing record rather than writing blind", async () => {
    setup({ record: null });
    expect(await linkLegacyRecord(MEMBER, RECORD)).toEqual({ ok: false, error: "record_not_found" });
  });

  it("returns a code, not the database text, when the write fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ updateError: { code: "42501", message: 'new row violates row-level security policy for table "legacy_members"' } });
    const result = await linkLegacyRecord(MEMBER, RECORD);
    expect(result).toEqual({ ok: false, error: "link_failed" });
    // The detail goes to the server log, not to the caller.
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("writes an audit row with ids only — never an email", async () => {
    setup({});
    await linkLegacyRecord(MEMBER, RECORD);
    const [audit] = adminRef.current!.callsFor("admin_audit_log", "insert");
    expect(audit).toBeTruthy();
    const payload = audit.payload as { action: string; target_id: string; details: unknown };
    expect(payload.action).toBe("legacy_record_linked");
    expect(payload.target_id).toBe(RECORD);
    expect(JSON.stringify(payload)).not.toMatch(/@/);
  });
});
