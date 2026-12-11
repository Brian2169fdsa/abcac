"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { isReversedStatus, normalizePaymentStatus } from "@/lib/payment-amounts";
import { paymentStatusLabel } from "@/lib/payment-status";

// Member-detail billing + review actions — closes parity gaps B6 (invoice
// admin controls), B7 (application review fields) and B8 (document deletion).
// These are MANUAL operations only: no Stripe is ever called. Every action
// RE-CHECKS the caller's portal_role server-side on the cookie-bound session
// (the client boolean is only a UI hint and is NEVER trusted for authz).
// Mirrors cockpit-actions.ts / task-actions.ts: requireCaller() → isAdminRole
// gate → createSupabaseAdminClient() write → admin_audit_log → revalidatePath.

type ActionResult = { ok: true } | { ok: false; error: string; message?: string };

const MEMBER_PAGE = (memberId: string) => `/admin/members/${memberId}`;

const INVOICE_STATUSES = ["paid", "unpaid", "void"] as const;
type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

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
 * Refuses (error "invoice_locked") when the invoice is refunded, partially
 * refunded, disputed or dispute-lost: the Stripe webhook wrote that status to
 * mirror what happened to the money, and a manual paid / unpaid / void would
 * hide the refund or chargeback from Finance.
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
  const { data: current, error: readError } = await admin
    .from("invoices")
    .select("status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!current) return { ok: false, error: "not_found" };
  const currentStatus = (current as { status?: string | null }).status ?? null;
  if (isReversedStatus(currentStatus)) {
    return {
      ok: false,
      error: "invoice_locked",
      message: `This invoice is ${paymentStatusLabel(currentStatus).toLowerCase()} in Stripe, so its status cannot be changed here. Manage the refund or dispute in the Stripe dashboard.`,
    };
  }

  // Compare-and-set on the status just read (IS NULL when it had none), so a
  // refund or dispute that the webhook records in between is not overwritten.
  const write = admin
    .from("invoices")
    .update({ status, paid_at: status === "paid" ? new Date().toISOString() : null })
    .eq("id", id)
    .eq("member_id", memberId);
  const { data: changed, error } = await (currentStatus === null
    ? write.is("status", null)
    : write.eq("status", currentStatus)
  ).select("id");
  if (error) return { ok: false, error: error.message };
  if (!changed || changed.length === 0) {
    return {
      ok: false,
      error: "invoice_changed",
      message: "This invoice changed while you were working. Reload the page and try again.",
    };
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

/** Money has moved against the invoice total: its amount is fixed. */
function invoiceAmountLocked(status: string | null): boolean {
  return normalizePaymentStatus(status) === "paid" || isReversedStatus(status);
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
 * Refuses (error "invoice_locked") to change the AMOUNT of an invoice that is
 * paid, refunded, partially refunded, disputed or dispute-lost: money has
 * already moved against that total, and Finance / the member's receipt read the
 * amount from this row. The description stays editable.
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
    // An invoice is money owed: zero (or anything that rounds to zero cents)
    // is as wrong as a negative amount. Void the invoice instead.
    if (!Number.isFinite(amount) || Math.round(amount * 100) <= 0) {
      return { ok: false, error: "bad_request", message: "Enter an amount greater than $0." };
    }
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

  if (patch.amount_cents === undefined) {
    const { error } = await admin
      .from("invoices")
      .update(patch)
      .eq("id", id)
      .eq("member_id", memberId);
    if (error) return { ok: false, error: error.message };
  } else {
    const { data: current, error: readError } = await admin
      .from("invoices")
      .select("status,amount_cents")
      .eq("id", id)
      .eq("member_id", memberId)
      .maybeSingle();
    if (readError) return { ok: false, error: readError.message };
    if (!current) return { ok: false, error: "not_found" };
    const row = current as { status?: string | null; amount_cents?: number | null };
    const currentStatus = row.status ?? null;

    if (row.amount_cents === patch.amount_cents) {
      // Amount unchanged (the edit form always sends it): nothing to guard.
      delete patch.amount_cents;
    } else if (invoiceAmountLocked(currentStatus)) {
      return {
        ok: false,
        error: "invoice_locked",
        message: `This invoice is ${paymentStatusLabel(currentStatus).toLowerCase()}, so its amount cannot be changed. Issue a new invoice for any difference.`,
      };
    }

    if (Object.keys(patch).length > 0) {
      // Compare-and-set on the status just read when the amount changes, so an
      // invoice that is paid in between keeps the amount that was paid.
      let write = admin.from("invoices").update(patch).eq("id", id).eq("member_id", memberId);
      if (patch.amount_cents !== undefined) {
        write = currentStatus === null ? write.is("status", null) : write.eq("status", currentStatus);
      }
      const { data: changed, error } = await write.select("id");
      if (error) return { ok: false, error: error.message };
      if (patch.amount_cents !== undefined && (!changed || changed.length === 0)) {
        return {
          ok: false,
          error: "invoice_changed",
          message: "This invoice changed while you were working. Reload the page and try again.",
        };
      }
    }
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

/** Longest note to the member accepted on an application (matches applications/actions.ts). */
const MAX_APPLICATION_NOTE = 2000;

/**
 * Set an application's review fields — `admin_notes` and `est_completion` (the
 * ETA the member sees). ADMIN-GATED. Complements app-status-control.tsx which
 * sets only the status. Stamps `reviewed_at`. Scoped by id AND member_id.
 * A note over MAX_APPLICATION_NOTE characters is refused (`note_too_long`).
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
  // The member reads this note in their portal. Same cap as the note on the
  // Applications page (applications/actions.ts); nothing is saved when it is over.
  if (admin_notes && admin_notes.length > MAX_APPLICATION_NOTE) {
    return {
      ok: false,
      error: "note_too_long",
      message: `Keep the note under ${MAX_APPLICATION_NOTE} characters (it is ${admin_notes.length}). Nothing was saved.`,
    };
  }
  const est = (review.est_completion ?? "").trim();
  const est_completion = est === "" ? null : est;

  const admin = createSupabaseAdminClient();
  const { error } = await admin
    .from("applications")
    .update({ admin_notes, est_completion, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) return { ok: false, error: error.message };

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

  const { error } = await admin
    .from("documents")
    .delete()
    .eq("id", id)
    .eq("member_id", memberId);
  if (error) return { ok: false, error: error.message };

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

type CreateInvoiceResult =
  | { ok: true; invoiceId: string | null; invoiceNumber: string | null }
  | { ok: false; error: string; message?: string };

const MAX_INVOICE_DESCRIPTION = 200;
/** $100,000.00 — far above any ABCAC fee, well inside the INTEGER cents column. */
const MAX_INVOICE_CENTS = 10_000_000;

/**
 * Issue a new unpaid invoice to a member. ADMIN-GATED. Replaces the browser
 * insert in create-invoice-form.tsx. `amount` is dollars and is stored as
 * integer cents; `invoice_number` is assigned by the database
 * (tr_set_invoice_number, migration 055) and the member's in-app notification
 * by trg_notify_invoice (migration 034). No Stripe is called.
 */
export async function createMemberInvoice(
  memberId: string,
  input: { description: string; amount: number },
): Promise<CreateInvoiceResult> {
  if (!memberId || typeof memberId !== "string" || !input || typeof input !== "object") {
    return { ok: false, error: "bad_request" };
  }
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!description) return { ok: false, error: "description_required", message: "Enter a description." };
  if (description.length > MAX_INVOICE_DESCRIPTION) {
    return {
      ok: false,
      error: "description_too_long",
      message: `Keep the description under ${MAX_INVOICE_DESCRIPTION} characters.`,
    };
  }
  const amount = typeof input.amount === "number" ? input.amount : Number.NaN;
  const amount_cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount_cents <= 0 || amount_cents > MAX_INVOICE_CENTS) {
    return {
      ok: false,
      error: "invalid_amount",
      message: "Enter an amount greater than $0 and no more than $100,000.",
    };
  }

  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: member } = await admin.from("profiles").select("id").eq("id", memberId).maybeSingle();
  if (!member) return { ok: false, error: "not_found", message: "That member no longer exists." };

  const { data: inserted, error } = await admin
    .from("invoices")
    .insert({ member_id: memberId, description, amount_cents, status: "unpaid" })
    .select("id,invoice_number")
    .single();
  if (error) return { ok: false, error: error.message };
  const row = (inserted ?? {}) as { id?: string | null; invoice_number?: string | null };

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: caller.userId,
      action: "invoice_created",
      target_table: "invoices",
      target_id: row.id ?? null,
      details: { member_id: memberId, amount_cents, description, invoice_number: row.invoice_number ?? null },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath(MEMBER_PAGE(memberId));
  revalidatePath("/admin/invoices");
  return { ok: true, invoiceId: row.id ?? null, invoiceNumber: row.invoice_number ?? null };
}
