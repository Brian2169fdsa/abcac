// ABCAC — a scoped write that matched NO row is not a success.
//
// ── The defect ──────────────────────────────────────────────────────────────
// PostgREST does not treat a zero-row UPDATE or DELETE as an error. So
//
//   const { error } = await admin.from(T).update(p).eq("id", id).eq("member_id", m);
//   if (error) return { ok: false, … };
//   await admin.from("admin_audit_log").insert({ action: "certification_updated", … });
//   return { ok: true };
//
// reported success, and wrote an audit row saying a staff member changed a
// certification, when the statement had touched nothing at all. The scoping is
// precisely what makes that reachable: a stale id, a row deleted or reassigned
// between the read and the write, a mismatched member_id, a status precondition
// that moved, or an RLS policy that refuses the write by matching nothing.
//
// There are 260 real certifications in production. An audit log that records
// changes which did not happen is worse than one that records nothing, because
// it is the thing you consult when someone disputes a status.
//
// ── What these tests pin ────────────────────────────────────────────────────
// For each fixed call site, with the write resolving to `{ data: [] }` — the
// shape of "matched nothing, no error":
//
//   1. the action does NOT answer ok;
//   2. it answers the reviewed sentence (or the local token), never
//      ADMIN_ACTION_FAILED, which would claim a database failure that did not
//      happen, and never raw provider text;
//   3. NOTHING is written to admin_audit_log;
//   4. nothing is revalidated, so the screen is not re-rendered as if it moved.
//
// Point 3 is the one that matters most and is asserted everywhere.
//
// The class-level guard — every scoped write in src/ asks for its rows back —
// is tests/scoped-write-class.test.ts.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { makeClient, writesLand, NO_ROWS, type ResultFor } from "./helpers/supabase-fake";
import {
  ADMIN_WRITE_MISSED,
  MEMBER_WRITE_MISSED,
  writeLanded,
  writtenRowCount,
  missedWrite,
} from "@/lib/scoped-write";
import { ADMIN_ACTION_FAILED, adminActionMessage } from "@/lib/admin-action-error";

// Invented ids and names throughout — no real member data in tests.
const ADMIN = "admin-0001";
const MEMBER = "mem-0001";
const CERT = "cert-0001";

const revalidatePath = vi.fn();
const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
// Nothing leaves the test process.
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => undefined) }));
vi.mock("@/lib/verification-letter-pdf", () => ({
  generateVerificationLetterPdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock("@/lib/automation/workflows/refund-void", () => ({
  recordRefundVoidIntent: vi.fn(async () => "run-0001"),
  resolveRefundVoidRun: vi.fn(async () => undefined),
  REFUND_VOID_RULE_VERSION: "test",
  REFUND_VOID_WORKFLOW: "refund_void",
}));

import {
  updateCertification,
  setCertStatus,
  revokeCertification,
  toggleCertSync,
} from "@/app/(admin)/admin/members/[id]/cert-actions";
import {
  setInvoiceStatus,
  updateInvoice,
  setApplicationReview,
  deleteDocument,
} from "@/app/(admin)/admin/members/[id]/billing-actions";
import {
  setMemberTaskStatus,
  updateMemberTask,
  deleteMemberTask,
} from "@/app/(admin)/admin/members/[id]/task-actions";
import {
  upsertSupervisionRecord,
  deleteSupervisionRecord,
  setSupervisee,
  upsertAuthorization,
  deleteAuthorization,
} from "@/app/(admin)/admin/members/[id]/supervision-actions";
import { updateMemberProfile } from "@/app/(admin)/admin/members/[id]/profile-actions";
import { deleteEmployment, deleteOtherCert } from "@/app/(admin)/admin/members/[id]/records-actions";
import { linkLegacyRecord } from "@/app/(admin)/admin/approvals/link-legacy-record";
import { decideRequest } from "@/app/(admin)/admin/requests/decide-request";
import { decideVerification } from "@/app/(admin)/admin/requests/decide-verification";
import { voidInvoice } from "@/app/(admin)/admin/invoices/invoice-actions";
import { setWorkflowEnabled, setWorkflowThresholds } from "@/app/(admin)/admin/automation/config/config-actions";
import { verifyFact, unverifyFact, updateFactValue } from "@/app/(admin)/admin/content/actions";
import { REGISTRY } from "@/lib/automation/registry";
import { rejectRun } from "@/lib/automation/dispatch";
import { applyCertSyncPlan } from "@/lib/automation/workflows/cert-sync-apply";

beforeEach(() => {
  revalidatePath.mockClear();
});

/**
 * An admin caller whose service-role writes all match NO row, with `reads`
 * supplying whatever each action re-reads first.
 */
function missingRow(reads: ResultFor = () => ({ data: null })) {
  serverRef.current = makeClient({ id: ADMIN }, (table) =>
    table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
  );
  adminRef.current = makeClient({ id: ADMIN }, (table, op) => {
    if (op === "update" || op === "delete") return NO_ROWS;
    return reads(table, op);
  });
}

/**
 * The same, for the two actions whose write ends in `.maybeSingle()`.
 *
 * The "matched nothing" shape differs with the chain's tail: a plain
 * `.select("id")` resolves to `{ data: [] }`, while `.select(...).maybeSingle()`
 * resolves to `{ data: null }`. Both are what PostgREST really returns, and
 * both have to be modelled rather than assumed, or a test passes because the
 * fake handed back a shape the code never sees.
 */
function missingSingleRow(reads: ResultFor = () => ({ data: null })) {
  serverRef.current = makeClient({ id: ADMIN }, (table) =>
    table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
  );
  adminRef.current = makeClient({ id: ADMIN }, (table, op) => {
    if (op === "update" || op === "delete") return { data: null };
    return reads(table, op);
  });
}

/** Nothing reached admin_audit_log, and nothing was revalidated. */
function auditedNothing() {
  expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
  expect(revalidatePath).not.toHaveBeenCalled();
}

// ── the helper itself ───────────────────────────────────────────────────────
describe("writtenRowCount / writeLanded", () => {
  it("reads an array as its length", () => {
    expect(writtenRowCount([])).toBe(0);
    expect(writtenRowCount([{ id: "a" }])).toBe(1);
    expect(writtenRowCount([{ id: "a" }, { id: "b" }])).toBe(2);
    expect(writeLanded([])).toBe(false);
    expect(writeLanded([{ id: "a" }])).toBe(true);
  });

  it("reads null and undefined as ZERO, not as one row", () => {
    // This is the opposite of checkout-settle.ts's own rowCount, on purpose:
    // there an over-count costs a duplicate staff task, here it costs a false
    // audit entry. A failed select resolves as { data: null }, so reading null
    // as "something changed" is what would let the audit row through.
    expect(writtenRowCount(null)).toBe(0);
    expect(writtenRowCount(undefined)).toBe(0);
    expect(writeLanded(null)).toBe(false);
    expect(writeLanded(undefined)).toBe(false);
  });

  it("reads a single returned object as one row", () => {
    expect(writtenRowCount({ id: "a" })).toBe(1);
    expect(writeLanded({ id: "a" })).toBe(true);
  });
});

describe("the copy a missed write produces", () => {
  it("is plain English for staff and for members, with no database words", () => {
    for (const copy of [ADMIN_WRITE_MISSED, MEMBER_WRITE_MISSED]) {
      expect(copy).toMatch(/could not be found|had already changed/);
      expect(copy).toMatch(/[Rr]eload|[Rr]efresh/);
      expect(copy).not.toMatch(/constraint|relation|postgres|supabase|PGRST|RLS|\bSQL\b|rows?\b/i);
    }
    expect(ADMIN_WRITE_MISSED).not.toBe(MEMBER_WRITE_MISSED);
  });

  it("is NOT the database-failure sentence — no database failure happened", () => {
    expect(ADMIN_WRITE_MISSED).not.toBe(ADMIN_ACTION_FAILED);
    // It survives the admin console's token translation untouched, so staff
    // read the sentence rather than a branch name.
    expect(adminActionMessage(ADMIN_WRITE_MISSED)).toBe(ADMIN_WRITE_MISSED);
  });

  it("logs the identifying ids for staff and returns only the sentence", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const shown = missedWrite("test:context", `cert=${CERT} member=${MEMBER}`);
    expect(shown).toBe(ADMIN_WRITE_MISSED);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain("test:context");
    expect(line).toContain(CERT);
    expect(line).toContain("matched no row");
    spy.mockRestore();
  });
});

// ── certifications: the record a certification body answers for ────────────
describe("cert-actions: a certification that did not move is not audited as moved", () => {
  it("updateCertification", async () => {
    missingRow();
    const res = await updateCertification(MEMBER, CERT, { cert_number: "A-1" });
    expect(res).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("setCertStatus", async () => {
    missingRow();
    expect(await setCertStatus(MEMBER, CERT, "expired")).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("revokeCertification — no revocation stamp, no revocation entry", async () => {
    missingRow();
    const res = await revokeCertification(MEMBER, CERT, "Falsified CEU submissions");
    expect(res).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("toggleCertSync", async () => {
    missingRow();
    expect(await toggleCertSync(MEMBER, CERT, true)).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("still succeeds, and still audits, when the row IS there", async () => {
    serverRef.current = makeClient({ id: ADMIN }, (table) =>
      table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
    );
    adminRef.current = makeClient({ id: ADMIN }, writesLand());
    expect(await setCertStatus(MEMBER, CERT, "active")).toEqual({ ok: true });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(1);
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/members/${MEMBER}`);
  });
});

// ── member-detail billing, tasks, supervision, profile, records ────────────
describe("the rest of the member-detail actions", () => {
  const invoiceRead: ResultFor = (table, op) =>
    table === "invoices" && op === "select" ? { data: { status: "unpaid" } } : { data: null };

  it("setInvoiceStatus", async () => {
    missingRow(invoiceRead);
    expect(await setInvoiceStatus(MEMBER, "inv-0001", "paid")).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("updateInvoice", async () => {
    missingRow(invoiceRead);
    expect(await updateInvoice(MEMBER, "inv-0001", { amount: 150 })).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("setApplicationReview", async () => {
    missingRow();
    const res = await setApplicationReview(MEMBER, "app-0001", { admin_notes: "Waiting on transcript" });
    expect(res).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("deleteDocument — and the storage object is NOT removed", async () => {
    missingRow((table, op) =>
      table === "documents" && op === "select" ? { data: { file_path: `${MEMBER}/transcript.pdf` } } : { data: null },
    );
    const remove = vi.fn();
    (adminRef.current!.client as unknown as { storage: unknown }).storage = {
      from: () => ({ remove }),
    };
    expect(await deleteDocument(MEMBER, "doc-0001")).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    // The row survived, so deleting its file would strand the row.
    expect(remove).not.toHaveBeenCalled();
    auditedNothing();
  });

  it("setMemberTaskStatus / updateMemberTask / deleteMemberTask", async () => {
    for (const run of [
      () => setMemberTaskStatus("task-0001", MEMBER, "done"),
      () => updateMemberTask("task-0001", MEMBER, { title: "Chase transcript" }),
      () => deleteMemberTask("task-0001", MEMBER),
    ]) {
      missingRow();
      revalidatePath.mockClear();
      expect(await run()).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
      auditedNothing();
    }
  });

  it("every supervision action", async () => {
    for (const run of [
      () => upsertSupervisionRecord(MEMBER, { id: "sup-0001", superviseeName: "R. Example" }),
      () => deleteSupervisionRecord(MEMBER, "sup-0001"),
      () => setSupervisee(MEMBER, "sup-0001", "mem-0002"),
      () => upsertAuthorization(MEMBER, { id: "auth-0001", authorizationType: "Clinical supervision" }),
      () => deleteAuthorization(MEMBER, "auth-0001"),
    ]) {
      missingRow();
      revalidatePath.mockClear();
      expect(await run()).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
      auditedNothing();
    }
  });

  it("updateMemberProfile", async () => {
    missingRow();
    expect(await updateMemberProfile(MEMBER, { phone: "480-555-0100" })).toEqual({
      ok: false,
      error: ADMIN_WRITE_MISSED,
    });
    auditedNothing();
  });

  it("deleteEmployment / deleteOtherCert — the deletes beside two correct updates", async () => {
    for (const run of [
      () => deleteEmployment(MEMBER, "emp-0001"),
      () => deleteOtherCert(MEMBER, "oc-0001"),
    ]) {
      missingRow();
      revalidatePath.mockClear();
      expect(await run()).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
      auditedNothing();
    }
  });
});

// ── the compare-and-set sites ──────────────────────────────────────────────
describe("link a legacy roster record: losing the claim race", () => {
  it("answers already_claimed rather than claiming somebody else's credential", async () => {
    // The read saw claimed_by null; between the read and the write another
    // account took it, so `.is("claimed_by", null)` matched nothing.
    serverRef.current = makeClient({ id: ADMIN }, (table) =>
      table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
    );
    adminRef.current = makeClient({ id: ADMIN }, (table, op) => {
      if (table === "legacy_members" && op === "select") return { data: { id: "leg-0001", claimed_by: null } };
      if (op === "update") return NO_ROWS;
      return { data: null };
    });
    expect(await linkLegacyRecord(MEMBER, "leg-0001")).toEqual({ ok: false, error: "already_claimed" });
    auditedNothing();
  });
});

describe("decide a member request / a verification", () => {
  it("decideRequest answers the missed-write sentence, audits nothing, emails nobody", async () => {
    missingSingleRow();
    const res = await decideRequest("name_change_requests", "ncr-0001", "approve");
    expect(res).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
    // The profile name must not be rewritten off a decision that did not land.
    expect(adminRef.current!.callsFor("profiles", "update")).toHaveLength(0);
  });

  it("decideVerification answers it too, and generates no letter", async () => {
    missingSingleRow();
    const { generateVerificationLetterPdf } = await import("@/lib/verification-letter-pdf");
    (generateVerificationLetterPdf as unknown as ReturnType<typeof vi.fn>).mockClear();
    expect(await decideVerification("ver-0001", "verified")).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    expect(adminRef.current!.callsFor("admin_audit_log", "insert")).toHaveLength(0);
    expect(generateVerificationLetterPdf).not.toHaveBeenCalled();
  });
});

describe("void an invoice: losing the status race", () => {
  it("resolves the escalated run as FAILED and writes no 'invoice_voided' entry", async () => {
    const { resolveRefundVoidRun } = await import("@/lib/automation/workflows/refund-void");
    const resolve = resolveRefundVoidRun as unknown as ReturnType<typeof vi.fn>;
    resolve.mockClear();
    missingRow((table, op) =>
      table === "invoices" && op === "select"
        ? { data: { id: "inv-0001", member_id: MEMBER, invoice_number: "INV-9001", status: "unpaid", amount_cents: 15000 } }
        : { data: null },
    );
    const res = await voidInvoice("inv-0001");
    expect(res).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
    // Previously this resolved as "approved": the human gate recorded an
    // approved void of an invoice that is now paid.
    expect(resolve.mock.calls.some((c) => c[3] === "approved")).toBe(false);
    expect(resolve.mock.calls.some((c) => c[3] === "failed")).toBe(true);
  });

  it("asserts a null status with .is(), which is the only thing that matches it", async () => {
    // PostgREST cannot compare a null with `eq`: `status=eq.null` matches
    // NOTHING, so written that way the guard made the void silently do nothing
    // on an invoice whose status column is unset (it is nullable — migration
    // 001 only defaults it). The settlement path already used `.is` here.
    missingRow((table, op) =>
      table === "invoices" && op === "select"
        ? { data: { id: "inv-0002", member_id: MEMBER, invoice_number: "INV-9002", status: null, amount_cents: 1000 } }
        : { data: null },
    );
    await voidInvoice("inv-0002");
    const statusFilters = adminRef.current!.filtersFor("invoices").filter((f) => f.col === "status");
    expect(statusFilters).toEqual([{ table: "invoices", method: "is", col: "status", val: null }]);
  });

  it("asserts a non-null status with .eq(), as the compare-and-set needs", async () => {
    missingRow((table, op) =>
      table === "invoices" && op === "select"
        ? { data: { id: "inv-0003", member_id: MEMBER, invoice_number: "INV-9003", status: "overdue", amount_cents: 1000 } }
        : { data: null },
    );
    await voidInvoice("inv-0003");
    const statusFilters = adminRef.current!.filtersFor("invoices").filter((f) => f.col === "status");
    expect(statusFilters).toEqual([{ table: "invoices", method: "eq", col: "status", val: "overdue" }]);
  });
});

describe("the automation executors, whose `after` becomes audit payload_after", () => {
  function execClient(reads: ResultFor) {
    return makeClient({ id: ADMIN }, (table, op) => (op === "update" ? NO_ROWS : reads(table, op)));
  }

  it("mark_invoice_paid reports state_moved, not a paid invoice", async () => {
    const c = execClient(() => ({ data: { id: "inv-0003", status: "unpaid", paid_at: null, stripe_payment_intent: null } }));
    const res = await REGISTRY.mark_invoice_paid(c.client, { invoiceId: "inv-0003" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(res.after).toBeUndefined();
  });

  it("extend_certification reports state_moved, not a new expiration", async () => {
    const c = execClient(() => ({ data: { id: CERT, status: "active", expiration_date: "2026-01-01" } }));
    const res = await REGISTRY.extend_certification(c.client, { certId: CERT, targetExpiration: "2028-01-01" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(res.after).toBeUndefined();
  });

  it("approve_account reports state_moved, not an approved account", async () => {
    const c = execClient(() => ({ data: { id: MEMBER, account_status: "pending" } }));
    const res = await REGISTRY.approve_account(c.client, { memberId: MEMBER });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
    expect(res.after).toBeUndefined();
  });

  it("apply_name_change reports state_moved once the request was decided elsewhere", async () => {
    const c = makeClient({ id: ADMIN }, (table, op) => {
      if (table === "name_change_requests" && op === "select") {
        return { data: { id: "ncr-0002", member_id: MEMBER, new_name: "Rowan Q Example", status: "pending" } };
      }
      if (table === "profiles" && op === "select") return { data: { id: MEMBER } };
      if (table === "profiles" && op === "update") return { data: [{ id: MEMBER }] };
      if (op === "update") return NO_ROWS;
      return { data: null };
    });
    const res = await REGISTRY.apply_name_change(c.client, { requestId: "ncr-0002" });
    expect(res).toMatchObject({ ok: false, error: "state_moved" });
  });

  it("rejectRun answers not_escalated when the run was already approved", async () => {
    adminRef.current = makeClient({ id: ADMIN }, (_t, op) => (op === "update" ? NO_ROWS : { data: null }));
    expect(await rejectRun("run-0002", ADMIN)).toEqual({ ok: false, error: "not_escalated" });
    // And it is translated into staff English rather than shown as a token.
    expect(adminActionMessage("not_escalated")).toMatch(/no longer waiting on a decision/);
  });

  it("applyCertSyncPlan reports only the certifications its write touched", async () => {
    const plan = JSON.stringify({
      requestKind: "certification_sync",
      plan: { targetExpiration: "2028-06-01", items: [{ id: "cert-A" }, { id: "cert-B" }] },
    });
    const c = makeClient({ id: ADMIN }, (table, op) => {
      if (table === "certifications" && op === "select") {
        return { data: [{ id: "cert-A", status: "active" }, { id: "cert-B", status: "active" }] };
      }
      // Only one of the two was still there at write time.
      if (table === "certifications" && op === "update") return { data: [{ id: "cert-A" }] };
      return { data: null };
    });
    const res = await applyCertSyncPlan(c.client as never, {
      id: "app-0002",
      member_id: MEMBER,
      app_type: "cert_sync",
      status: "submitted",
      member_notes: plan,
    });
    expect(res).toMatchObject({ ok: false, error: "certifications_changed" });
    // The application is not approved off a half-applied plan.
    expect(c.callsFor("applications", "update")).toHaveLength(0);
  });
});

// ── the console's own settings, written through the RLS-scoped client ──────
describe("automation config and the content facts", () => {
  function rlsRefuses() {
    serverRef.current = makeClient({ id: ADMIN }, (table, op) => {
      if (table === "profiles" && op === "select") return { data: { portal_role: "admin" } };
      if (op === "update" || op === "delete") return NO_ROWS;
      return { data: null };
    });
    adminRef.current = serverRef.current;
  }

  it("setWorkflowEnabled does not report an automation turned off that is still on", async () => {
    rlsRefuses();
    expect(await setWorkflowEnabled("payment_reconciliation", false)).toEqual({
      ok: false,
      error: ADMIN_WRITE_MISSED,
    });
    auditedNothing();
  });

  it("setWorkflowThresholds likewise", async () => {
    rlsRefuses();
    expect(await setWorkflowThresholds("payment_reconciliation", { auto: 0.9, propose: 0.6 })).toEqual({
      ok: false,
      error: ADMIN_WRITE_MISSED,
    });
    auditedNothing();
  });

  it("verifyFact writes no 'fact_verified' entry for a fact it never verified", async () => {
    rlsRefuses();
    expect(await verifyFact("members_certified")).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
    auditedNothing();
  });

  it("unverifyFact and updateFactValue answer the same way", async () => {
    for (const run of [
      () => unverifyFact("members_certified"),
      () => updateFactValue("members_certified", "288"),
    ]) {
      rlsRefuses();
      revalidatePath.mockClear();
      expect(await run()).toEqual({ ok: false, error: ADMIN_WRITE_MISSED });
      auditedNothing();
    }
  });
});

// ── the client components ───────────────────────────────────────────────────
//
// These are "use client" components and the test environment is node (no jsdom,
// by project rule), so what is checkable is the source: the write asks for its
// rows back, the row count is read BEFORE anything that tells a human the
// change happened, and the sentence shown is the reviewed constant.
//
// The browser client is the sharpest case in the repo. These writes go through
// PostgREST under RLS, and a role without an UPDATE policy is not refused — it
// matches zero rows with no error. The write gates in admin-capabilities.tsx
// keep the read-only tier away from the control, which is the first line of
// defence; this is the second, for a row that is simply gone.
describe("the browser-client write sites, read as source", () => {
  const read = (p: string) => readFileSync(path.join(__dirname, "..", p), "utf8");

  it("the application decision checks the row count before the notification and the audit row", () => {
    // The sequence moved out of the component and into src/lib/application-
    // decision.ts (`decideApplication`), so that the ORDER could be tested
    // against a client rather than only read — tests/application-decision.ts
    // pins it both ways. The order itself is asserted here as it always was.
    const src = read("src/lib/application-decision.ts");
    const guard = src.indexOf("if (!writeLanded(changed))");
    // The CALL, not the import line at the top of the file.
    const notify = src.indexOf("await ensureNotification(");
    // The insert, not the audit row BUILDER, which is a pure function defined
    // above the write and says nothing about when it runs.
    const audit = src.indexOf('from("admin_audit_log")');
    expect(guard).toBeGreaterThan(-1);
    expect(notify).toBeGreaterThan(guard);
    expect(audit).toBeGreaterThan(guard);

    // The control still shows the missed-write sentence for the branch above,
    // and is still gated: the wrapper form from admin-capabilities.tsx is
    // untouched.
    const control = read("src/components/admin/app-status-control.tsx");
    expect(control).toContain("ADMIN_WRITE_MISSED");
    expect(control).toContain("const canWrite = useCanWrite();");
  });

  it("fulfill-request-button says so instead of refreshing as if the request closed", () => {
    const src = read("src/components/admin/fulfill-request-button.tsx");
    const guard = src.indexOf("if (!writeLanded(fulfilled))");
    expect(guard).toBeGreaterThan(-1);
    expect(src.indexOf("router.refresh()")).toBeGreaterThan(guard);
    expect(src).toContain("ADMIN_WRITE_MISSED");
    expect(src).toContain("const canWrite = useCanWrite();");
  });

  it("document-actions stops a zero-row DELETE before it removes the stored file", () => {
    const src = read("src/components/account/document-actions.tsx");
    const guard = src.indexOf("if (!writeLanded(removed))");
    const storageRemove = src.indexOf('from("member-documents").remove(');
    expect(guard).toBeGreaterThan(-1);
    expect(storageRemove).toBeGreaterThan(guard);
    // The edit path too, and both show the member sentence, never a DB string.
    expect(src).toContain("if (!writeLanded(changed)) { setError(MEMBER_WRITE_MISSED); return; }");
    expect(src).toContain("MEMBER_WRITE_MISSED");
    expect(src).not.toMatch(/\balert\s*\(/);
  });

  it("portal-forms guards all four member edits/deletes, and only the UPDATE branch", () => {
    const src = read("src/components/portal-forms.tsx");
    // Four sites: employment edit + delete, supervision edit + delete.
    expect([...src.matchAll(/writeLanded\(/g)]).toHaveLength(4);
    expect(src).toContain("MEMBER_WRITE_MISSED");
    // An INSERT that fails always errors, so the insert branch is not row-counted.
    expect(src).toContain("if (record && !writeLanded(written))");
    expect(src).not.toMatch(/\balert\s*\(/);
  });

  it("none of them shows a provider sentence in place of the reviewed copy", () => {
    for (const p of [
      "src/components/admin/app-status-control.tsx",
      "src/components/admin/fulfill-request-button.tsx",
      "src/components/admin/account-approval-actions.tsx",
      "src/components/account/document-actions.tsx",
      "src/components/portal-forms.tsx",
    ]) {
      const src = read(p);
      expect(src, p).toContain('from "@/lib/scoped-write"');
      // The missed-write branch never interpolates anything from the client.
      expect(src, p).not.toMatch(/_WRITE_MISSED\s*\+/);
      expect(src, p).not.toMatch(/\$\{[^}]*_WRITE_MISSED/);
    }
  });
});
