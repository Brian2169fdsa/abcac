"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import {
  recordRefundVoidIntent,
  resolveRefundVoidRun,
  REFUND_VOID_RULE_VERSION,
  REFUND_VOID_WORKFLOW,
} from "@/lib/automation/workflows/refund-void";
import { missedWrite, writeLanded } from "@/lib/scoped-write";

// Void an invoice from Admin → Invoices & Receipts.
//
// Voiding was reachable only from a member's own detail page
// (members/[id]/billing-actions.ts → setInvoiceStatus), so a staff member who
// had just issued an invoice on THIS page and needed to take it back had to go
// and find the member first — and the consultant's review found no void button
// at all. This is that button, on the page the invoice was created from.
//
// It is also the half of the refund/void pair that was not yet wired to the
// `refund_void` human gate. Refunds go through it already
// (finance/payments/[id]/refund-actions.ts): the decision is written as an
// escalated automation run BEFORE the state changes and closed "approved"
// afterwards, so Admin → Automation shows the same run history an engine
// decision would have. `refund_void` has no registry executor and its rule
// always escalates, so nothing about this can ever run unattended — that is
// why the workflow shows as off and why that is the correct state for it.
//
// Security follows the (admin) server-action pattern exactly: requireCaller()
// re-reads portal_role from the cookie-bound session → isAdminRole gate →
// service-role write → admin_audit_log → revalidatePath. NO Stripe call is
// made: voiding closes out an unpaid invoice, it never moves money. A PAID
// invoice is refused here precisely because money has moved and giving it back
// is a refund, which belongs on the payment detail page.

type ActionResult = { ok: true } | { ok: false; error: string };

const INVOICES_PAGE = "/admin/invoices";

/** Statuses already closed out — voiding one again is a no-op, not an action. */
const ALREADY_CLOSED_STATUSES = new Set(["void", "voided", "canceled", "cancelled", "refunded"]);

interface InvoiceRow {
  id: string;
  member_id: string | null;
  invoice_number: string | null;
  status: string | null;
  amount_cents: number | null;
}

/** Re-read the caller from the cookie session. Returns the user id + role. */
async function requireCaller(): Promise<
  | { ok: true; userId: string; role: string | null }
  | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  return { ok: true, userId: user.id, role: profile?.portal_role ?? null };
}

/**
 * Void an unpaid invoice. ADMIN-GATED.
 *
 * A voided invoice is excluded from the member's amount due and
 * /api/stripe/invoice-checkout refuses to create a Checkout session for it, so
 * this both closes the invoice out and makes it unpayable — the two halves the
 * portal already honoured but had no button for here.
 */
export async function voidInvoice(id: string, note?: string | null): Promise<ActionResult> {
  if (!id) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from("invoices")
    .select("id,member_id,invoice_number,status,amount_cents")
    .eq("id", id)
    .maybeSingle();
  const invoice = data as InvoiceRow | null;
  if (!invoice) return { ok: false, error: "invoice_not_found" };

  const status = String(invoice.status ?? "").trim().toLowerCase();
  // A paid invoice's money is already in; taking it back is a refund, and a
  // refund is issued from the payment detail page so it reaches Stripe.
  if (status === "paid") return { ok: false, error: "invoice_paid" };
  if (ALREADY_CLOSED_STATUSES.has(status)) return { ok: false, error: "invoice_already_closed" };

  const trimmedNote = (note ?? "").trim() || null;

  // Human gate: record the escalated refund_void run BEFORE the state changes.
  const runId = await recordRefundVoidIntent(admin, {
    entityType: "invoice",
    entityId: invoice.id,
    memberId: invoice.member_id,
    summary:
      `Admin void of invoice ${invoice.invoice_number ?? invoice.id} ` +
      `(${((invoice.amount_cents ?? 0) / 100).toFixed(2)} USD, was ${invoice.status ?? "unknown"})` +
      `${trimmedNote ? ` — ${trimmedNote}` : ""}. Voids are never automated; closed out by staff.`,
  });

  let write = admin
    .from("invoices")
    .update({ status: "void", paid_at: null })
    .eq("id", invoice.id);
  // Re-assert the precondition in the write itself, so two staff members
  // clicking at once cannot have the second one void an invoice the first
  // one's member has just paid. `.is` for a null status, because PostgREST
  // cannot compare a null with `eq` — written as `eq` it matched nothing and
  // the void silently did not happen.
  write = invoice.status == null ? write.is("status", null) : write.eq("status", invoice.status);
  const { data: voided, error } = await write.select("id");
  if (error) {
    await resolveRefundVoidRun(admin, runId, caller.userId, "failed", `Invoice void failed: ${error.message}`);
    return { ok: false, error: error.message };
  }
  // Losing that race is not a database error — it matches zero rows. Reporting
  // success here resolved the escalated refund_void run as APPROVED and wrote
  // an audit row with payload_after status 'void', for an invoice that is now
  // paid. The run is resolved as failed instead and nothing is audited.
  if (!writeLanded(voided)) {
    await resolveRefundVoidRun(
      admin,
      runId,
      caller.userId,
      "failed",
      `Invoice void did not apply: ${invoice.id} is no longer ${invoice.status ?? "unset"}.`,
    );
    return { ok: false, error: missedWrite("admin/invoices:void", `invoice=${invoice.id} was=${invoice.status ?? "unset"}`) };
  }

  await resolveRefundVoidRun(admin, runId, caller.userId, "approved");

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      approved_by: caller.userId,
      action: "invoice_voided",
      target_table: "invoices",
      target_id: invoice.id,
      details: {
        workflow: REFUND_VOID_WORKFLOW,
        member_id: invoice.member_id,
        invoice_number: invoice.invoice_number,
        amount_cents: invoice.amount_cents,
        note: trimmedNote,
      },
      decision_tier: "escalate",
      rule_version: REFUND_VOID_RULE_VERSION,
      automation_run_id: runId,
      payload_before: { status: invoice.status },
      payload_after: { status: "void" },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(INVOICES_PAGE);
  if (invoice.member_id) revalidatePath(`/admin/members/${invoice.member_id}`);
  return { ok: true };
}
