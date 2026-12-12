import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeClient, writesLand, type ResultFor, type QueryResult } from "./helpers/supabase-fake";
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import {
  setInvoiceStatus,
  updateInvoice,
  setApplicationReview,
  deleteDocument,
} from "@/app/(admin)/admin/members/[id]/billing-actions";

beforeEach(() => {
  revalidatePath.mockClear();
  // These actions now LOG the provider reason and return a staff sentence, so
  // the real text goes through console.error. Silenced here; what reaches the
  // log is asserted in tests/admin-billing-action-masking.test.ts.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * `invoiceStatus` is what the invoice-status pre-read (added for the voided
 * invoice guard) sees: a status string, or null for "no such invoice for this
 * member". It defaults to "unpaid" — an open, editable, payable invoice.
 */
function setup(opts: {
  user: { id: string } | null;
  callerRole: string | null;
  adminResult?: ResultFor;
  invoiceStatus?: string | null;
}) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  const invoiceStatus = opts.invoiceStatus === undefined ? "unpaid" : opts.invoiceStatus;
  const custom = opts.adminResult;
  adminRef.current = makeClient(opts.user, writesLand((table, op) => {
    if (table === "invoices" && op === "select") {
      return { data: invoiceStatus === null ? null : { status: invoiceStatus } };
    }
    return custom ? custom(table, op) : { data: null };
  }));
}

describe("setInvoiceStatus", () => {
  it("rejects missing ids or an invalid status", async () => {
    setup({ user: { id: "u1" }, callerRole: "admin" });
    expect(await setInvoiceStatus("", "i1", "paid")).toEqual({ ok: false, error: "bad_request" });
    expect(await setInvoiceStatus("m1", "", "paid")).toEqual({ ok: false, error: "bad_request" });
    expect(await setInvoiceStatus("m1", "i1", "refunded")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("admin: marks paid (stamps paid_at), scoped by id + member_id, audits", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect((upd.payload as Record<string, unknown>).status).toBe("paid");
    expect((upd.payload as Record<string, unknown>).paid_at).toBeTruthy();
    expect(upd.filters).toContainEqual({ col: "id", val: "i1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ admin_id: "admin1", action: "invoice_status_changed" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("admin: unpaid/void clears paid_at", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    await setInvoiceStatus("m1", "i1", "void");
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect((upd.payload as Record<string, unknown>).paid_at).toBeNull();
  });

  it("reports an update error as the staff sentence, not the provider's", async () => {
    // Was `{ error: "nope" }` — the provider's own text, straight onto the
    // console. Nothing on this control is typed, so the site masks.
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "invoices" && op === "update" ? { error: { message: "nope" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({
      ok: false,
      error: ADMIN_ACTION_FAILED,
    });
  });

  it("returns invoice_not_found when the invoice is not this member's", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: null });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "invoice_not_found" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
  });

  // A closed-out invoice must never be resurrected as money the office took.
  for (const closed of ["void", "voided", "canceled", "cancelled", "refunded", "VOID"]) {
    it(`refuses marking a ${closed} invoice paid`, async () => {
      setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: closed });
      expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "invoice_not_payable" });
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  }

  it("still lets admin reopen a voided invoice as unpaid", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: "void" });
    expect(await setInvoiceStatus("m1", "i1", "unpaid")).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect((upd.payload as Record<string, unknown>).status).toBe("unpaid");
    expect((upd.payload as Record<string, unknown>).paid_at).toBeNull();
  });

  it("still lets admin void an unpaid invoice", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: "unpaid" });
    expect(await setInvoiceStatus("m1", "i1", "void")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(1);
  });
});

describe("updateInvoice", () => {
  it("rejects an empty patch", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await updateInvoice("m1", "i1", {})).toEqual({ ok: false, error: "bad_request" });
  });

  it("rejects a blank description / negative amount", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await updateInvoice("m1", "i1", { description: "  " })).toEqual({ ok: false, error: "bad_request" });
    expect(await updateInvoice("m1", "i1", { amount: -5 })).toEqual({ ok: false, error: "bad_request" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await updateInvoice("m1", "i1", { amount: 10 })).toEqual({ ok: false, error: "forbidden" });
  });

  it("admin: converts dollars to cents and trims description", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await updateInvoice("m1", "i1", { amount: 150.5, description: "  Renewal  " })).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect(upd.payload).toEqual({ amount_cents: 15050, description: "Renewal" });
    expect(upd.filters).toContainEqual({ col: "id", val: "i1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "invoice_updated" });
  });

  it("returns invoice_not_found when the invoice is not this member's", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: null });
    expect(await updateInvoice("m1", "i1", { amount: 10 })).toEqual({ ok: false, error: "invoice_not_found" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
  });

  for (const closed of ["void", "cancelled", "refunded"]) {
    it(`refuses re-pricing a ${closed} invoice`, async () => {
      setup({ user: { id: "admin1" }, callerRole: "admin", invoiceStatus: closed });
      expect(await updateInvoice("m1", "i1", { amount: 10 })).toEqual({ ok: false, error: "invoice_not_payable" });
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
    });
  }
});

describe("setApplicationReview", () => {
  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await setApplicationReview("m1", "a1", { admin_notes: "x" })).toEqual({ ok: false, error: "forbidden" });
  });

  it("admin: writes admin_notes + est_completion + reviewed_at, scoped, audits", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setApplicationReview("m1", "a1", { admin_notes: "  looks good  ", est_completion: "2026-08-01" })).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("applications", "update")[0];
    expect(upd.payload).toMatchObject({ admin_notes: "looks good", est_completion: "2026-08-01" });
    expect((upd.payload as Record<string, unknown>).reviewed_at).toBeTruthy();
    expect(upd.filters).toContainEqual({ col: "id", val: "a1" });
    expect(upd.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "application_reviewed" });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("admin: empty fields become null", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    await setApplicationReview("m1", "a1", { admin_notes: "   ", est_completion: "  " });
    const upd = adminRef.current!.callsFor("applications", "update")[0];
    expect(upd.payload).toMatchObject({ admin_notes: null, est_completion: null });
  });
});

describe("deleteDocument", () => {
  it("rejects missing ids", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await deleteDocument("", "d1")).toEqual({ ok: false, error: "bad_request" });
  });

  it("forbids a plain member caller", async () => {
    setup({ user: { id: "u1" }, callerRole: "member" });
    expect(await deleteDocument("m1", "d1")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.calls).toHaveLength(0);
  });

  it("admin: deletes the row scoped by id + member_id and audits", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "documents" && op === "select" ? { data: { file_path: "u1/doc.pdf" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await deleteDocument("m1", "d1")).toEqual({ ok: true });
    const del = adminRef.current!.callsFor("documents", "delete")[0];
    expect(del.filters).toContainEqual({ col: "id", val: "d1" });
    expect(del.filters).toContainEqual({ col: "member_id", val: "m1" });
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      action: "document_deleted",
      details: { member_id: "m1", file_path: "u1/doc.pdf" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("reports a delete error as the staff sentence, not the provider's", async () => {
    // Was `{ error: "denied" }`, which told a staff member nothing and named
    // our database back at them.
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "documents" && op === "delete" ? { error: { message: "denied" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await deleteDocument("m1", "d1")).toEqual({ ok: false, error: ADMIN_ACTION_FAILED });
  });
});
