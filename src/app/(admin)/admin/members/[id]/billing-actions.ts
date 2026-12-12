"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
// The closed-out invoice statuses — one definition, shared with
// /api/stripe/invoice-checkout (which refuses a Checkout session for them) and
// /account/invoices (which does not offer a Pay Now button for them).
import { isNonPayableInvoiceStatus } from "@/lib/invoice-payability";
import { missedWrite, writeLanded } from "@/lib/scoped-write";

// Member-detail billing + review actions — closes parity gaps B6 (invoice
// admin controls), B7 (application review fields) and B8 (document deletion).
// These are MANUAL operations only: no Stripe is ever called. Every action
// RE-CHECKS the caller's portal_role server-side on the cookie-bound session
// (the client boolean is only a UI hint and is NEVER trusted for authz).
// Mirrors cockpit-actions.ts / task-actions.ts: requireCaller() → isAdminRole
// gate → createSupabaseAdminClient() write → admin_audit_log → revalidatePath.

type ActionResult = { ok: true } | { ok: false; error: string };

const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

const INVOICE_STATUSES = ["paid", "unpaid", "void"] as const;
type InvoiceStatus = (typeof INVOICE_STATUSES)[number];


/**
 * Read an invoice's current status, scoped by id AND member_id. Returns
 * `undefined` when the row does not exist for that member.
 */
async function readInvoiceStatus(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  memberId: string,
  id: string,
): Promise<string | null | undefined> {
  const { data } = await admin
    .from("invoices")
    .select("status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  const row = data as { status?: string | null } | null;
  if (!row) return undefined;
  return row.status ?? null;
}

const DOCUMENTS_BUCKET = "member-documents";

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
 * Set an invoice's status to a MANUAL state (paid | unpaid | void). ADMIN-GATED.
 * Stamps `paid_at` when moving to "paid" and clears it otherwise so the member's
 * billing view stays consistent. Scoped by id AND member_id. No Stripe involved.
 *
 * A voided / cancelled / refunded invoice is CLOSED: it can be reopened to
 * "unpaid" (the recovery path for a mistaken void) but can never be marked
 * "paid" straight from a closed state — that would record money the office
 * never took, and it is the same resurrection that the automation registry's
 * mark_invoice_paid refuses with "state_moved".
 */
export async function setInvoiceStatus(
  memberId: string,
  id: string,
  status: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };
  if (!INVOICE_STATUSES.includes(status as InvoiceStatus)) {
    return { ok: false, error: "bad_request" };
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();

  const current = await readInvoiceStatus(admin, memberId, id);
  if (current === undefined) return { ok: false, error: "invoice_not_found" };
  if (status === "paid" && isNonPayableInvoiceStatus(current)) {
    return { ok: false, error: "invoice_not_payable" };
  }

  const { data: changed, error } = await admin
    .from("invoices")
    .update({ status, paid_at: status === "paid" ? new Date().toISOString() : null })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  // The readInvoiceStatus() check above closes the precondition, not the race:
  // the row can still be deleted or reassigned between that read and this
  // write, and a zero-row UPDATE is not an error. Audit nothing in that case.
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:invoice", `invoice=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "invoice_status_changed",
      target_table: "invoices",
      target_id: id,
      details: { member_id: memberId, status },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

type InvoiceFields = {
  amount?: number | null;
  description?: string | null;
};

/**
 * Edit an invoice's amount and/or description. ADMIN-GATED. `amount` is dollars
 * and is stored as integer cents. Only provided fields are patched; a non-empty
 * patch is required. Scoped by id AND member_id.
 *
 * A voided / cancelled / refunded invoice is closed and cannot be re-priced —
 * reopen it to "unpaid" first if it really is still owed.
 */
export async function updateInvoice(
  memberId: string,
  id: string,
  fields: InvoiceFields,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };

  const patch: { amount_cents?: number; description?: string } = {};
  if (fields.amount !== undefined && fields.amount !== null) {
    const amount = Number(fields.amount);
    if (!Number.isFinite(amount) || amount < 0) return { ok: false, error: "bad_request" };
    patch.amount_cents = Math.round(amount * 100);
  }
  if (fields.description !== undefined && fields.description !== null) {
    const description = String(fields.description).trim();
    if (!description) return { ok: false, error: "bad_request" };
    patch.description = description;
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();

  const current = await readInvoiceStatus(admin, memberId, id);
  if (current === undefined) return { ok: false, error: "invoice_not_found" };
  if (isNonPayableInvoiceStatus(current)) {
    return { ok: false, error: "invoice_not_payable" };
  }

  const { data: changed, error } = await admin
    .from("invoices")
    .update(patch)
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:invoice", `invoice=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "invoice_updated",
      target_table: "invoices",
      target_id: id,
      details: { member_id: memberId, ...patch },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

type ApplicationReview = {
  admin_notes?: string | null;
  est_completion?: string | null;
};

/**
 * Set an application's review fields — `admin_notes` and `est_completion` (the
 * ETA the member sees). ADMIN-GATED. Complements app-status-control.tsx which
 * sets only the status. Stamps `reviewed_at`. Scoped by id AND member_id.
 */
export async function setApplicationReview(
  memberId: string,
  id: string,
  review: ApplicationReview,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin_notes = (review.admin_notes ?? "").trim() || null;
  const est = (review.est_completion ?? "").trim();
  const est_completion = est === "" ? null : est;

  const admin = createSupabaseAdminClient();
  const { data: changed, error } = await admin
    .from("applications")
    .update({ admin_notes, est_completion, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!writeLanded(changed)) {
    return { ok: false, error: missedWrite("admin/member:application-review", `application=${id} member=${memberId}`) };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "application_reviewed",
      target_table: "applications",
      target_id: id,
      details: { member_id: memberId, admin_notes, est_completion },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}

/**
 * Delete a document row (scoped by id AND member_id) and best-effort remove the
 * underlying storage object from the `member-documents` bucket. ADMIN-GATED.
 * The row deletion is authoritative — a storage-removal failure does not fail
 * the action.
 */
export async function deleteDocument(
  memberId: string,
  id: string,
): Promise<ActionResult> {
  if (!memberId || !id) return { ok: false, error: "bad_request" };

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();

  // Look up the storage path before deleting the row so we can clean up the object.
  let filePath: string | null = null;
  try {
    const { data } = await admin
      .from("documents")
      .select("file_path")
      .eq("id", id)
      .eq("member_id", memberId)
      .maybeSingle();
    filePath = (data as { file_path?: string | null } | null)?.file_path ?? null;
  } catch {
    /* best-effort lookup */
  }

  const { data: removed, error } = await admin
    .from("documents")
    .delete()
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  // Checked BEFORE the storage cleanup below. A zero-row delete that still ran
  // the cleanup would leave the surviving row pointing at a file that is gone.
  if (!writeLanded(removed)) {
    return { ok: false, error: missedWrite("admin/member:document-delete", `document=${id} member=${memberId}`) };
  }

  // Best-effort storage cleanup — never fails the action.
  if (filePath) {
    try {
      await admin.storage?.from(DOCUMENTS_BUCKET).remove([filePath]);
    } catch {
      /* best-effort */
    }
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "document_deleted",
      target_table: "documents",
      target_id: id,
      details: { member_id: memberId, file_path: filePath },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  return { ok: true };
}
