"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
// The closed-out invoice statuses — one definition, shared with
// /api/stripe/invoice-checkout (which refuses a Checkout session for them) and
// /account/invoices (which does not offer a Pay Now button for them).
import { isNonPayableInvoiceStatus } from "@/lib/invoice-payability";
import { missedWrite, writeLanded } from "@/lib/scoped-write";
import { describeError, logAndMask } from "@/lib/member-safe-error";
import { ADMIN_ACTION_FAILED } from "@/lib/admin-action-error";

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

// ── What a staff member reads when one of these writes fails ───────────────
//
// Every write below used to answer `{ ok: false, error: error.message }`, and
// the two panels that call them (member-invoice-manage.tsx,
// member-application-review.tsx) print that through `adminActionMessage`,
// which passes NON-token prose straight through on purpose. So Postgres's own
// sentence — `new row for relation "invoices" violates check constraint ...`,
// `relation "public.documents" does not exist`, a bare SQLSTATE — went onto
// the staff screen verbatim. src/lib/admin-action-error.ts's header says those
// call sites stopped doing that; these four had not.
//
// The replacement is a decision PER SITE, not one rule, and each site states
// its own below:
//
//   • MASK — log the provider text and answer ADMIN_ACTION_FAILED, the
//     sentence the module already carries for a failure the screen cannot
//     improve on. Used where nothing a staff member typed reaches the
//     statement, so there is nothing on screen for them to correct.
//   • TRANSLATE — answer the specific token for a failure they CAN fix, where
//     a retry of the same input could never work. The provider text is still
//     logged: masking is not discarding, and neither is translating.
//
// The pick is made on Postgres's SQLSTATE, never on its prose.

/**
 * The SQLSTATE a PostgREST error carries, or "" when it carries none.
 *
 * supabase-js RESOLVES a failed query (`{ data: null, error }`, nothing
 * thrown), and the object it resolves with is a PostgrestError carrying
 * Postgres's own five-digit code beside the message. That code is what makes a
 * translate/mask decision possible at all: the message is text we must never
 * show, while the code is a class we can act on.
 */
function sqlState(error: unknown): string {
  return String((error as { code?: unknown } | null | undefined)?.code ?? "");
}

/** 22003 numeric_value_out_of_range — an integer column could not hold it. */
const OUT_OF_RANGE = "22003";

/**
 * The two SQLSTATEs Postgres raises for text a DATE column cannot read:
 * 22007 invalid_datetime_format ("invalid input syntax for type date") and
 * 22008 datetime_field_overflow ("date/time field value out of range").
 */
const NOT_A_DATE = new Set(["22007", "22008"]);


/**
 * Read an invoice's current status, scoped by id AND member_id.
 *
 * Three outcomes, and the third is the one this used to lose. supabase-js
 * RESOLVES a failed query — `{ data: null, error }`, nothing thrown — so
 * `const { data } = await ...` bound no error, no enclosing try/catch would
 * have seen one, and a read that did not answer arrived looking exactly like a
 * row that is not there. Both callers turn "not there" into
 * `invoice_not_found`, so a staff member whose read failed was told "That
 * invoice is no longer there. Reload the page." about an invoice that exists —
 * and the reload then showed it, which reads as the console lying to them.
 *
 * A read that did not answer is not evidence about the row. `read_failed` is
 * the token for exactly that: see TOKEN_MESSAGES in
 * src/lib/admin-action-error.ts, whose sentence deliberately claims only that
 * nothing was written.
 */
type InvoiceStatusRead =
  | { ok: true; status: string | null }
  | { ok: false; error: string };

async function readInvoiceStatus(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  memberId: string,
  id: string,
): Promise<InvoiceStatusRead> {
  const { data, error } = await admin
    .from("invoices")
    .select("status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (error) {
    console.error(
      `[admin/member:invoice-read] invoice=${id} member=${memberId} status read did not answer: ${describeError(error)}`,
    );
    return { ok: false, error: "read_failed" };
  }
  const row = data as { status?: string | null } | null;
  if (!row) return { ok: false, error: "invoice_not_found" };
  return { ok: true, status: row.status ?? null };
}

const DOCUMENTS_BUCKET = "member-documents";

/**
 * Re-read the caller from the cookie session. Returns the user id + role.
 *
 * The role read has the same swallow readInvoiceStatus had, with the
 * consequence pointed at the person rather than the record: `const { data:
 * profile } = await ...` bound no error, so a `profiles` read that did not
 * answer left `role` null, `isAdminRole(null)` is false, and every caller
 * answered `forbidden` — "Your access level cannot make this change. Ask an
 * administrator." An administrator reading that about themselves has been told
 * something false about their own account, and the next step it gives them is
 * the wrong one.
 *
 * Failing CLOSED is still right and does not change: the action returns here,
 * before the role gate and before the admin client exists, so nothing is
 * written on a read we could not complete. What changes is only the sentence,
 * because "we could not check who you are" and "you are not allowed" are
 * different facts and staff act differently on them.
 */
async function requireCaller(): Promise<
  | { ok: true; userId: string; role: string | null }
  | { ok: false; error: string }
> {
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile, error } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (error) {
    console.error(
      `[admin/member:caller-role] caller=${user.id} role read did not answer: ${describeError(error)}`,
    );
    return { ok: false, error: "role_check_failed" };
  }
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

  // `read_failed` or `invoice_not_found`, never conflated: the first says the
  // database did not answer, the second says the row is not this member's.
  const current = await readInvoiceStatus(admin, memberId, id);
  if (!current.ok) return current;
  if (status === "paid" && isNonPayableInvoiceStatus(current.status)) {
    return { ok: false, error: "invoice_not_payable" };
  }

  const { data: changed, error } = await admin
    .from("invoices")
    .update({ status, paid_at: status === "paid" ? new Date().toISOString() : null })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) {
    // MASK. Nothing the staff member typed reaches this statement: `status` is
    // already narrowed to the three manual states above, and `paid_at` is
    // generated here. So every failure left — a check constraint, a column the
    // deployed database does not have, a connection that went away — is ours
    // and not theirs, and there is nothing on the screen for them to correct.
    // The generic sentence is the whole truth we have for them; the reason
    // goes to the server log.
    return { ok: false, error: logAndMask("admin/member:invoice-status", error, ADMIN_ACTION_FAILED) };
  }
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

  // As in setInvoiceStatus: a read that did not answer is not a missing row.
  const current = await readInvoiceStatus(admin, memberId, id);
  if (!current.ok) return current;
  if (isNonPayableInvoiceStatus(current.status)) {
    return { ok: false, error: "invoice_not_payable" };
  }

  const { data: changed, error } = await admin
    .from("invoices")
    .update(patch)
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (error) {
    // TRANSLATE one class, MASK the rest. `amount_cents` is an INTEGER column
    // (001_initial_schema) and the validation above rejects only a negative or
    // non-finite amount, so a big enough figure — anything over about $21.4m —
    // overflows it and Postgres answers 22003. That one IS the staff member's
    // to fix, and re-sending the same figure could never work, so it gets the
    // sentence that says so instead of "try again". `description` is TEXT and
    // unbounded, so there is no length class to translate here. Everything
    // else masks.
    if (sqlState(error) === OUT_OF_RANGE) {
      console.error(
        `[admin/member:invoice] invoice=${id} member=${memberId} amount out of range: ${describeError(error)}`,
      );
      return { ok: false, error: "amount_too_large" };
    }
    return { ok: false, error: logAndMask("admin/member:invoice", error, ADMIN_ACTION_FAILED) };
  }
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
  if (error) {
    // TRANSLATE one class, MASK the rest. `est_completion` is a DATE column
    // (001_initial_schema) and the trim above is the only thing that happens
    // to it, so a value the browser's date picker did not produce —
    // "31/12/2027" typed into a text fallback, a pasted "next March" —
    // reaches Postgres as text and comes back 22007 or 22008. That is the
    // staff member's to correct and no number of retries fixes it, so it gets
    // its own sentence. `admin_notes` is TEXT and unbounded, so there is no
    // length class here. Everything else masks.
    if (NOT_A_DATE.has(sqlState(error))) {
      console.error(
        `[admin/member:application-review] application=${id} member=${memberId} est_completion is not a date: ${describeError(error)}`,
      );
      return { ok: false, error: "invalid_date" };
    }
    return {
      ok: false,
      error: logAndMask("admin/member:application-review", error, ADMIN_ACTION_FAILED),
    };
  }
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
  if (error) {
    // MASK. A delete carries no staff input at all — only the two ids the page
    // already held — so nothing on screen is theirs to correct. A foreign key
    // still pointing at the row, an RLS refusal, a dropped connection: all
    // ours. Note what this must NOT say. A failed delete is not evidence the
    // document is gone, and `read_failed` in TOKEN_MESSAGES is the precedent —
    // a database that did not answer must never be reported as a record that
    // is no longer there. ADMIN_ACTION_FAILED claims only that the change was
    // not saved, which is true.
    return { ok: false, error: logAndMask("admin/member:document-delete", error, ADMIN_ACTION_FAILED) };
  }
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
