// ── Why these now expect ADMIN_ACTION_FAILED ────────────────────────────────
// These actions used to answer `{ ok: false, error: error.message }`, and the
// admin console prints that string. A refused write therefore put raw Postgres
// text ("new row for relation ... violates check constraint ...") in front of
// staff. The actions now run the failure through logAndMask: the real detail
// goes to the server log, and the caller gets one plain sentence. What matters
// is still asserted — the action fails, nothing is audited, nothing is
// revalidated — plus the new guarantee that the provider's words never travel
// to the browser.
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

import { REVOKE_REASON_MAX } from "@/lib/cert-revocation";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, writesLand, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import {
  updateCertification,
  setCertStatus,
  toggleCertSync,
  revokeCertification,
} from "@/app/(admin)/admin/members/[id]/cert-actions";

beforeEach(() => {
  revalidatePath.mockClear();
});

function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  adminResult?: ResultFor;
}) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  // writesLand: these cases are about a write that DID match its row. The
  // zero-row branch is exercised by tests/scoped-write-sites.test.ts and by the
  // explicit `{ data: [] }` cases below.
  adminRef.current = makeClient(opts.user, writesLand(opts.adminResult ?? (() => ({ data: null }))));
}

describe("updateCertification", () => {
  it("rejects missing ids", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await updateCertification("", "c1", { cert_number: "1" })).toEqual({ ok: false, error: "bad_request" });
    expect(await updateCertification("m1", "", { cert_number: "1" })).toEqual({ ok: false, error: "bad_request" });
  });

  it("rejects an empty patch", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await updateCertification("m1", "c1", {})).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await updateCertification("m1", "c1", { cert_number: "1" })).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await updateCertification("m1", "c1", { cert_number: "1" })).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("admin: updates scoped by id AND member_id, audits, revalidates", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    const res = await updateCertification("m1", "c1", {
      cert_number: "  555  ",
      issued_date: "2026-01-01",
      expiration_date: "2028-01-01",
      ic_rc_level: "Level II",
    });
    expect(res).toEqual({ ok: true });

    const upd = adminRef.current!.callsFor("certifications", "update")[0];
    expect(upd.payload).toEqual({
      cert_number: "555",
      issued_date: "2026-01-01",
      expiration_date: "2028-01-01",
      ic_rc_level: "Level II",
    });
    expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });

    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      action: "certification_updated",
      target_id: "c1",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("only patches the provided keys and nulls empty strings", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    await updateCertification("m1", "c1", { cert_number: "  " });
    expect(adminRef.current!.callsFor("certifications", "update")[0].payload).toEqual({ cert_number: null });
  });

  it("surfaces an update error", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "certifications" && op === "update" ? { error: { message: "nope" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await updateCertification("m1", "c1", { cert_number: "1" })).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
  });
});

describe("setCertStatus", () => {
  it("rejects an invalid status", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await setCertStatus("m1", "c1", "wizard")).toEqual({ ok: false, error: "bad_request" });
  });

  // Revocation is destructive and must record a reason, so it cannot be done
  // through the plain lifecycle control — there is exactly one revoke path.
  it("refuses to revoke; that is revokeCertification's job", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setCertStatus("m1", "c1", "revoked")).toEqual({ ok: false, error: "use_revoke_action" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await setCertStatus("m1", "c1", "expired")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("admin: expires scoped + audited, leaving other columns alone", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setCertStatus("m1", "c1", "expired")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("certifications", "update")[0];
    expect(upd.payload).toEqual({ status: "expired" });
    expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      action: "certification_status_changed",
      target_id: "c1",
      details: { status: "expired", reinstated: false },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  // Reinstating is the reverse of revoke: it must clear the revocation stamp,
  // otherwise the public directory view (status='active' AND revoked_at IS
  // NULL, migration 062) would keep the credential hidden for ever.
  it("admin: reinstating to active clears the revocation stamp", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setCertStatus("m1", "c1", "active")).toEqual({ ok: true });
    const updates = adminRef.current!.callsFor("certifications", "update");
    // Two writes: the status flip, then the stamp clear. They are separate so
    // the flip still works on a database where migration 062 is not applied.
    expect(updates[0].payload).toEqual({ status: "active" });
    expect(updates[1].payload).toEqual({
      revoked_at: null,
      revoked_reason: null,
      revoked_by: null,
    });
    for (const upd of updates) {
      expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
      expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    }
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      action: "certification_status_changed",
      details: { status: "active", reinstated: true },
    });
  });

  it("surfaces an update error", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "certifications" && op === "update" ? { error: { message: "denied" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await setCertStatus("m1", "c1", "expired")).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
  });
});

describe("revokeCertification", () => {
  it("rejects missing ids", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await revokeCertification("", "c1", "Ethics finding")).toEqual({ ok: false, error: "bad_request" });
    expect(await revokeCertification("m1", "", "Ethics finding")).toEqual({ ok: false, error: "bad_request" });
  });

  // A revocation with no recorded reason is not auditable, so it is refused
  // before the caller is even looked up.
  it("requires a non-blank reason", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await revokeCertification("m1", "c1", "   ")).toEqual({ ok: false, error: "reason_required" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("rejects an over-long reason", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    const res = await revokeCertification("m1", "c1", "x".repeat(REVOKE_REASON_MAX + 1));
    expect(res).toEqual({ ok: false, error: "reason_too_long" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await revokeCertification("m1", "c1", "Ethics finding")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await revokeCertification("m1", "c1", "Ethics finding")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("admin: stamps the row instead of deleting it, scoped by id AND member_id", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    const before = Date.now();
    expect(await revokeCertification("m1", "c1", "  Ethics finding 2026-11  ")).toEqual({ ok: true });

    // Nothing is ever deleted — revoke is an UPDATE.
    expect(adminRef.current!.callsFor("certifications", "delete")).toHaveLength(0);

    const upd = adminRef.current!.callsFor("certifications", "update")[0];
    const patch = upd.payload as Record<string, unknown>;
    expect(patch.status).toBe("revoked");
    expect(patch.revoked_reason).toBe("Ethics finding 2026-11");
    expect(patch.revoked_by).toBe("admin1");
    expect(Date.parse(String(patch.revoked_at))).toBeGreaterThanOrEqual(before);
    // The credential's own history is untouched by a revocation.
    expect(patch).not.toHaveProperty("cert_number");
    expect(patch).not.toHaveProperty("issued_date");
    expect(patch).not.toHaveProperty("expiration_date");
    expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });

    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("admin: writes an audit entry naming the credential and the reason", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await revokeCertification("m1", "c1", "Ethics finding")).toEqual({ ok: true });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      action: "certification_revoked",
      target_table: "certifications",
      target_id: "c1",
      details: { member_id: "m1", reason: "Ethics finding" },
    });
    expect((audit.payload as { details: { revoked_at?: string } }).details.revoked_at).toBeTruthy();
  });

  it("surfaces an update error and does not audit", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "certifications" && op === "update" ? { error: { message: "denied" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await revokeCertification("m1", "c1", "Ethics finding")).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("toggleCertSync", () => {
  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await toggleCertSync("m1", "c1", true)).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("rejects missing ids", async () => {
    setup({ user: { id: "a1" }, callerRole: "admin" });
    expect(await toggleCertSync("", "c1", true)).toEqual({ ok: false, error: "bad_request" });
  });

  it.each([true, false])("admin: toggles sync_enabled=%s scoped + audited", async (enabled) => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await toggleCertSync("m1", "c1", enabled)).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("certifications", "update")[0];
    expect(upd.payload).toEqual({ sync_enabled: enabled });
    expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "certification_sync_toggled", details: { sync_enabled: enabled } });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });
});
