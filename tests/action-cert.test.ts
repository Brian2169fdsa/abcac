import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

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
  adminRef.current = makeClient(opts.user, opts.adminResult ?? (() => ({ data: null })));
}

/** The stored certification the actions read before writing. */
const STORED = {
  id: "c1",
  member_id: "m1",
  cert_type: "CADAC",
  cert_number: "100",
  issued_date: "2025-01-01",
  expiration_date: "2027-01-01",
  ic_rc_level: null,
  status: "active",
};
const withCert = (cert: Record<string, unknown> | null = STORED, updateError?: unknown): ResultFor => (table, op): QueryResult =>
  table === "certifications" && op === "select"
    ? { data: cert }
    : table === "certifications" && op === "update" && updateError
      ? { error: updateError }
      : { data: null };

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
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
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
    // Old → new for every changed field.
    expect((audit.payload as { details: unknown }).details).toMatchObject({
      member_id: "m1",
      changes: {
        cert_number: { from: "100", to: "555" },
        issued_date: { from: "2025-01-01", to: "2026-01-01" },
        expiration_date: { from: "2027-01-01", to: "2028-01-01" },
        ic_rc_level: { from: null, to: "Level II" },
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("only patches the provided keys and nulls empty strings", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    await updateCertification("m1", "c1", { cert_number: "  " });
    expect(adminRef.current!.callsFor("certifications", "update")[0].payload).toEqual({ cert_number: null });
  });

  it("surfaces an update error", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert(STORED, { message: "nope" }) });
    expect(await updateCertification("m1", "c1", { cert_number: "1" })).toEqual({ ok: false, error: "nope" });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it.each([
    ["a malformed issued date", { issued_date: "01/02/2026" }],
    ["an impossible issued date", { issued_date: "2026-02-30" }],
    ["a malformed expiration date", { expiration_date: "next year" }],
    ["an impossible expiration date", { expiration_date: "2027-13-01" }],
    ["an over-long certificate number", { cert_number: "9".repeat(65) }],
    ["a non-string field", { cert_number: 42 as unknown as string }],
  ])("refuses %s before touching the database", async (_n, fields) => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    expect(await updateCertification("m1", "c1", fields)).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it.each([
    ["both dates given", { issued_date: "2026-05-01", expiration_date: "2026-04-30" }],
    ["a new expiration before the STORED issue date", { expiration_date: "2024-12-31" }],
    ["a new issue date after the STORED expiration", { issued_date: "2027-01-02" }],
  ])("refuses an expiration before the issue date: %s", async (_n, fields) => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    const res = await updateCertification("m1", "c1", fields);
    expect(res).toMatchObject({ ok: false, error: "bad_request" });
    expect((res as { message?: string }).message).toContain("before the issued date");
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("accepts an expiration on the issue date, and compares stored timestamps by their date", async () => {
    setup({
      user: { id: "admin1" },
      callerRole: "admin",
      adminResult: withCert({ ...STORED, issued_date: "2025-01-01T00:00:00+00:00" }),
    });
    expect(await updateCertification("m1", "c1", { expiration_date: "2025-01-01" })).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("certifications", "update")[0].payload).toEqual({ expiration_date: "2025-01-01" });
  });

  it("returns not_found when the certification is not this member's — nothing written", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert(null) });
    expect(await updateCertification("m2", "c1", { cert_number: "1" })).toMatchObject({ ok: false, error: "not_found" });
    const read = adminRef.current!.callsFor("certifications", "select")[0];
    expect(read.filters).toEqual([{ col: "id", val: "c1" }, { col: "member_id", val: "m2" }]);
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("writes and audits only the fields that actually change; an unchanged save is a no-op", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    expect(
      await updateCertification("m1", "c1", { cert_number: "100", issued_date: "2025-01-01", expiration_date: "2029-01-01", ic_rc_level: "" }),
    ).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("certifications", "update")[0].payload).toEqual({ expiration_date: "2029-01-01" });
    const details = (adminRef.current!.callsFor("admin_audit_log", "insert")[0].payload as { details: Record<string, unknown> }).details;
    expect(details.changes).toEqual({ expiration_date: { from: "2027-01-01", to: "2029-01-01" } });

    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    expect(await updateCertification("m1", "c1", { cert_number: "100", expiration_date: "2027-01-01" })).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("explains a duplicate certificate number", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert(STORED, { code: "23505", message: "duplicate key" }) });
    const res = await updateCertification("m1", "c1", { cert_number: "52" });
    expect(res).toMatchObject({ ok: false, error: "duplicate_cert_number" });
    expect((res as { message?: string }).message).toContain("CADAC");
  });
});

describe("setCertStatus", () => {
  it.each(["wizard", "pending", "inactive", "", "Active", 7 as unknown as string])("rejects a status outside the allowed list (%s)", async (status) => {
    setup({ user: { id: "a1" }, callerRole: "admin", adminResult: withCert() });
    expect(await setCertStatus("m1", "c1", status)).toMatchObject({ ok: false, error: "bad_request" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await setCertStatus("m1", "c1", "revoked")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it.each(["active", "expired", "suspended", "revoked"] as const)("admin: sets status %s scoped + audited old → new", async (status) => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert({ ...STORED, status: "pending" }) });
    expect(await setCertStatus("m1", "c1", status)).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("certifications", "update")[0];
    expect(upd.payload).toEqual({ status });
    expect(upd.filters).toContainEqual({ col: "id", val: "c1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "certification_status_changed", target_id: "c1", details: { member_id: "m1", previous_status: "pending", status } });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("surfaces an update error", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert(STORED, { message: "denied" }) });
    expect(await setCertStatus("m1", "c1", "revoked")).toEqual({ ok: false, error: "denied" });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("returns not_found for a certification that is not this member's", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert(null) });
    expect(await setCertStatus("m2", "c1", "revoked")).toMatchObject({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
  });

  it("setting the status it already has writes nothing and audits nothing", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: withCert() });
    expect(await setCertStatus("m1", "c1", "active")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("certifications", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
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
