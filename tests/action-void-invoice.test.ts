import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, type ResultFor, type QueryResult } from "./helpers/supabase-fake";

// Admin void action (Admin → Invoices & Receipts). Same shape as
// action-refund.test.ts: a cookie-bound server client for the authz re-read and
// a service-role client for the writes, both faked.
//
// Voiding was reachable only from a member's own detail page, and was the half
// of the refund/void pair not yet wired to the `refund_void` human gate. These
// tests pin down both: who may void what, and that every void leaves the same
// escalated-run trail a refund does.

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));

import { voidInvoice } from "@/app/(admin)/admin/invoices/invoice-actions";

const INVOICE = {
  id: "inv-1",
  member_id: "m1",
  invoice_number: "INV-0001",
  status: "unpaid",
  amount_cents: 15000,
};

function setup(opts: {
  user?: { id: string } | null;
  callerRole?: string | null;
  invoice?: Record<string, unknown> | null;
  updateError?: unknown;
  /** Rows the void UPDATE reports back. `[]` is the lost-the-race shape. */
  voidedRows?: unknown[];
}) {
  const user = opts.user === undefined ? { id: "admin1" } : opts.user;
  const role = opts.callerRole === undefined ? "admin" : opts.callerRole;
  const invoice = opts.invoice === undefined ? INVOICE : opts.invoice;

  serverRef.current = makeClient(user, (table) =>
    table === "profiles" ? { data: { portal_role: role } } : { data: null },
  );
  const adminResult: ResultFor = (table, op): QueryResult => {
    if (table === "invoices" && op === "select") return { data: invoice };
    if (table === "invoices" && op === "update") {
      return { data: opts.voidedRows ?? [{ id: "inv-1" }], error: opts.updateError ?? null };
    }
    if (table === "automation_runs" && op === "insert") return { data: { id: "run-1" } };
    return { data: null };
  };
  adminRef.current = makeClient(user, adminResult);
}

beforeEach(() => {
  revalidatePath.mockClear();
});

describe("voidInvoice — guards", () => {
  it("rejects a missing id", async () => {
    setup({});
    expect(await voidInvoice("")).toEqual({ ok: false, error: "bad_request" });
  });

  it("returns unauthorized with no session", async () => {
    setup({ user: null, callerRole: null });
    expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "unauthorized" });
  });

  it("refuses a non-admin caller, whatever the client sent", async () => {
    setup({ callerRole: "member" });
    expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "forbidden" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
  });

  it("returns invoice_not_found for an invoice that is not there", async () => {
    setup({ invoice: null });
    expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "invoice_not_found" });
  });

  it("refuses to void a PAID invoice — that is a refund, and it must reach Stripe", async () => {
    setup({ invoice: { ...INVOICE, status: "paid" } });
    expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "invoice_paid" });
    expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
    // No human-gate run is opened for an action that was never going to happen.
    expect(adminRef.current!.callsFor("automation_runs", "insert")).toHaveLength(0);
  });

  for (const status of ["void", "voided", "canceled", "cancelled", "refunded", "VOID", " void "]) {
    it(`treats a ${JSON.stringify(status)} invoice as already closed`, async () => {
      setup({ invoice: { ...INVOICE, status } });
      expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "invoice_already_closed" });
      expect(adminRef.current!.callsFor("invoices", "update")).toHaveLength(0);
    });
  }
});

describe("voidInvoice — voiding", () => {
  for (const status of ["unpaid", "open", "overdue"]) {
    it(`voids a ${status} invoice`, async () => {
      setup({ invoice: { ...INVOICE, status } });
      expect(await voidInvoice("inv-1")).toEqual({ ok: true });

      const update = adminRef.current!.callsFor("invoices", "update")[0];
      expect(update.payload).toEqual({ status: "void", paid_at: null });
      expect(update.filters).toContainEqual({ col: "id", val: "inv-1" });
      // The precondition is re-asserted in the write, so two staff members
      // clicking at once cannot have the second void an invoice the member
      // has just paid in between.
      expect(update.filters).toContainEqual({ col: "status", val: status });
    });
  }

  it("records the decision as an escalated refund_void run before the state changes", async () => {
    setup({});
    await voidInvoice("inv-1", "Issued to the wrong member");

    const run = adminRef.current!.callsFor("automation_runs", "insert")[0];
    expect(run, "a void must leave the same run trail a refund does").toBeTruthy();
    expect(run.payload).toMatchObject({
      workflow: "refund_void",
      entity_type: "invoice",
      entity_id: "inv-1",
      member_id: "m1",
      tier: "escalate",
      // There is no registry executor for this workflow — a void can only ever
      // be a human decision, so no action is ever staged.
      staged_action: null,
      status: "escalated",
    });
    expect(String((run.payload as { summary?: string }).summary)).toContain("INV-0001");
    expect(String((run.payload as { summary?: string }).summary)).toContain("Issued to the wrong member");

    // …and is closed "approved" by the admin who signed off.
    const resolve = adminRef.current!.callsFor("automation_runs", "update")[0];
    expect(resolve.payload).toMatchObject({ status: "approved", resolved_by: "admin1" });

    // The run is opened BEFORE the invoice write.
    const order = adminRef.current!.calls.map((c) => `${c.table}:${c.op}`);
    expect(order.indexOf("automation_runs:insert")).toBeLessThan(order.indexOf("invoices:update"));
  });

  it("writes an audit entry carrying the workflow and the before/after state", async () => {
    setup({});
    await voidInvoice("inv-1");
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({
      admin_id: "admin1",
      approved_by: "admin1",
      action: "invoice_voided",
      target_table: "invoices",
      target_id: "inv-1",
      decision_tier: "escalate",
      automation_run_id: "run-1",
      payload_before: { status: "unpaid" },
      payload_after: { status: "void" },
    });
  });

  it("revalidates the invoices page and the member's own page", async () => {
    setup({});
    await voidInvoice("inv-1");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/invoices");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/members/m1");
  });

  it("closes the run as failed and reports the error when the write fails", async () => {
    setup({ updateError: { message: "db unavailable" } });
    expect(await voidInvoice("inv-1")).toEqual({ ok: false, error: "db unavailable" });

    const resolve = adminRef.current!.callsFor("automation_runs", "update")[0];
    expect(resolve.payload).toMatchObject({ status: "failed" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
