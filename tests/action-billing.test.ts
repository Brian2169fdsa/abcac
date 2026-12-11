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
  setInvoiceStatus,
  updateInvoice,
  setApplicationReview,
  deleteDocument,
} from "@/app/(admin)/admin/members/[id]/billing-actions";

beforeEach(() => {
  revalidatePath.mockClear();
});

function setup(opts: { user: { id: string } | null; callerRole: string | null; adminResult?: ResultFor }) {
  serverRef.current = makeClient(opts.user, (table) =>
    table === "profiles" ? { data: { portal_role: opts.callerRole } } : { data: null },
  );
  adminRef.current = makeClient(opts.user, opts.adminResult ?? invoiceWithStatus("unpaid"));
}

/**
 * Admin-client results for an invoice currently in `status`: setInvoiceStatus
 * reads the row first (to refuse refunded / disputed invoices) and then expects
 * the compare-and-set update to return the row it changed.
 */
function invoiceWithStatus(status: string | null, updated: unknown[] = [{ id: "i1" }]): ResultFor {
  return (table, op): QueryResult => {
    if (table === "invoices" && op === "select") return { data: { status } };
    if (table === "invoices" && op === "update") return { data: updated };
    return { data: null };
  };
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

  it("surfaces an update error", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "invoices" && op === "update"
        ? { error: { message: "nope" } }
        : table === "invoices" && op === "select"
          ? { data: { status: "unpaid" } }
          : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "nope" });
  });

  it.each(["refunded", "partially_refunded", "disputed", "dispute_lost"])(
    "refuses to overwrite a %s invoice with paid, unpaid or void",
    async (locked) => {
      for (const next of ["paid", "unpaid", "void"]) {
        setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceWithStatus(locked) });
        const res = await setInvoiceStatus("m1", "i1", next);
        expect(res.ok).toBe(false);
        if (res.ok) continue;
        expect(res.error).toBe("invoice_locked");
        expect(res.message).toMatch(/cannot be changed here/);
        expect(res.message).not.toContain("_"); // human label, not the raw status
        // Nothing was written, audited or revalidated.
        expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
        expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
        expect(revalidatePath).not.toHaveBeenCalled();
      }
    },
  );

  it("reads the invoice scoped by id + member_id before deciding", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceWithStatus("disputed") });
    await setInvoiceStatus("m1", "i1", "paid");
    const read = adminRef.current!.callsFor("invoices", "select")[0];
    expect(read.filters).toContainEqual({ col: "id", val: "i1" });
    expect(read.filters).toContainEqual({ col: "member_id", val: "m1" });
  });

  it("guards the write on the status it read, so a refund landing in between is kept", async () => {
    // The row read as unpaid, but the guarded update matched nothing (the
    // webhook moved it to refunded in between).
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceWithStatus("unpaid", []) });
    const res = await setInvoiceStatus("m1", "i1", "paid");
    expect(res).toMatchObject({ ok: false, error: "invoice_changed" });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect(upd.filters).toContainEqual({ col: "status", val: "unpaid" });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("returns not_found when the invoice does not belong to the member", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: () => ({ data: null }) });
    expect(await setInvoiceStatus("m1", "i1", "paid")).toEqual({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("still allows paid → unpaid and unpaid → void on ordinary invoices", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceWithStatus("paid") });
    expect(await setInvoiceStatus("m1", "i1", "unpaid")).toEqual({ ok: true });
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceWithStatus("unpaid") });
    expect(await setInvoiceStatus("m1", "i1", "void")).toEqual({ ok: true });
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
    expect(await updateInvoice("m1", "i1", { amount: -5 })).toMatchObject({ ok: false, error: "bad_request" });
  });

  it("rejects a zero amount (and one that rounds to zero cents) with a plain message, before any read or write", async () => {
    for (const amount of [0, 0.004, -0.001, Number.NaN]) {
      setup({ user: { id: "admin1" }, callerRole: "admin" });
      expect(await updateInvoice("m1", "i1", { amount, description: "Renewal" })).toEqual({
        ok: false,
        error: "bad_request",
        message: "Enter an amount greater than $0.",
      });
      expect(adminRef.current!.calls).toHaveLength(0);
    }
  });

  it("still accepts the smallest real amount (one cent)", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await updateInvoice("m1", "i1", { amount: 0.01 })).toMatchObject({ ok: true });
    expect(adminRef.current!.callsFor("invoices", "update")[0].payload).toMatchObject({ amount_cents: 1 });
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

  /** Admin-client results for an invoice in `status` worth `amount_cents`. */
  function invoiceRow(status: string | null, amount_cents: number, updated: unknown[] = [{ id: "i1" }]): ResultFor {
    return (table, op): QueryResult => {
      if (table === "invoices" && op === "select") return { data: { status, amount_cents } };
      if (table === "invoices" && op === "update") return { data: updated };
      return { data: null };
    };
  }

  it.each(["paid", "refunded", "partially_refunded", "disputed", "dispute_lost"])(
    "refuses to change the amount of a %s invoice",
    async (locked) => {
      setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceRow(locked, 15000) });
      const res = await updateInvoice("m1", "i1", { amount: 100, description: "Renewal" });
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error).toBe("invoice_locked");
      expect(res.message).toMatch(/amount cannot be changed/);
      expect(res.message).not.toContain("_"); // human label, not the raw status
      const read = adminRef.current!.callsFor("invoices", "select")[0];
      expect(read.filters).toContainEqual({ col: "id", val: "i1" });
      expect(read.filters).toContainEqual({ col: "member_id", val: "m1" });
      // Nothing was written, audited or revalidated.
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
      expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("still lets the description of a paid invoice change (amount left alone)", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceRow("paid", 15000) });
    expect(await updateInvoice("m1", "i1", { description: "Renewal 2026" })).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("invoices", "update")[0].payload).toEqual({ description: "Renewal 2026" });
    // Same amount re-sent with a new description is not an amount change.
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceRow("paid", 15000) });
    expect(await updateInvoice("m1", "i1", { amount: 150, description: "Renewal 2026" })).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("invoices", "update")[0].payload).toEqual({ description: "Renewal 2026" });
  });

  it("changes the amount of an unpaid invoice, guarded on the status it read", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceRow("unpaid", 15000) });
    expect(await updateInvoice("m1", "i1", { amount: 100 })).toEqual({ ok: true });
    const upd = adminRef.current!.callsFor("invoices", "update")[0];
    expect(upd.payload).toEqual({ amount_cents: 10000 });
    expect(upd.filters).toContainEqual({ col: "status", val: "unpaid" });
  });

  it("reports invoice_changed when the invoice was paid between the read and the write", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: invoiceRow("unpaid", 15000, []) });
    const res = await updateInvoice("m1", "i1", { amount: 100 });
    expect(res).toMatchObject({ ok: false, error: "invoice_changed" });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("returns not_found when the invoice does not belong to the member", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult: () => ({ data: null }) });
    expect(await updateInvoice("m1", "i1", { amount: 100 })).toEqual({ ok: false, error: "not_found" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
  });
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

  it("admin: refuses a note over 2000 characters with a clear message and saves nothing", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    const res = await setApplicationReview("m1", "a1", { admin_notes: "x".repeat(2001) });
    expect(res).toMatchObject({ ok: false, error: "note_too_long" });
    expect((res as { message?: string }).message).toContain("2000 characters");
    expect(adminRef.current!.callsFor("applications", "update")).toHaveLength(0);
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  });

  it("admin: accepts a note of exactly 2000 characters (after trimming)", async () => {
    setup({ user: { id: "admin1" }, callerRole: "admin" });
    expect(await setApplicationReview("m1", "a1", { admin_notes: `  ${"x".repeat(2000)}  ` })).toEqual({ ok: true });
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

  it("surfaces a delete error", async () => {
    const adminResult: ResultFor = (table, op): QueryResult =>
      table === "documents" && op === "delete" ? { error: { message: "denied" } } : { data: null };
    setup({ user: { id: "admin1" }, callerRole: "admin", adminResult });
    expect(await deleteDocument("m1", "d1")).toEqual({ ok: false, error: "denied" });
  });
});
