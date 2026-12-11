// ABCAC — automation SWEEP (cron-driven trigger for scan-based workflows).
//
// Some entities are created by client-side inserts (e.g. CEU submissions go
// straight to Postgres from the member form), so there's no server hook to call
// dispatch() at write time. The sweep is the uniform trigger: on a schedule it
// scans for actionable rows and hands each to dispatch(), skipping anything that
// already has an automation_runs row for that workflow (idempotent — a row is
// processed at most once). Scans are gated on the workflow being enabled, so a
// disabled workflow does no work.

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getWorkflowConfig, isGloballyPaused } from "./config";
import { dispatch } from "./dispatch";
import { DAY_MS, isoDate } from "./time";
import { DUNNING_AGE_DAYS } from "./workflows/dunning";
import { RENEWAL_WINDOW_DAYS } from "./workflows/invoice-generation";
import { REQUIRED_DOC_BY_APP_TYPE, docAlreadyCovered } from "./workflows/doc-request";
import {
  LINKED_RECORD_COLUMNS,
  PAID_PAYMENT_STATUSES,
  PAYMENT_LINK_COLUMNS,
  isSettleableLinkType,
  paymentAlreadyTied,
  paymentTiedByOrigin,
  unsettledLinkFromRow,
  type LinkedRecordRow,
  type PaymentLinkFields,
  type UnsettledLink,
} from "./workflows/payment-reconciliation";
import { ISSUANCE_APP_TYPES, ISSUANCE_RECENT_DAYS } from "./workflows/certificate-issuance";
import { CERT_SYNC_APP_TYPE, CERT_SYNC_PENDING_STATUSES } from "./workflows/cert-sync";
import { INBOX_RECENT_DAYS, profileIdForEmail } from "./workflows/inbox-member";
import { PRINT_RECENT_DAYS, isPrintProduct } from "./workflows/print-request";
import { deactivatedMemberIds } from "./member-status";
import { fetchAllRows } from "./paging";

export { fetchAllRows, SWEEP_PAGE_SIZE } from "./paging";

/** `.in()` filters travel in the URL — keep id lists comfortably short. */
const ID_CHUNK = 200;

/** True when an automation_runs row already exists for (workflow, entityId). */
export async function hasExistingRun(
  admin: SupabaseClient,
  workflow: string,
  entityId: string,
): Promise<boolean> {
  const { data } = await admin
    .from("automation_runs")
    .select("id")
    .eq("workflow", workflow)
    .eq("entity_id", entityId)
    .limit(1)
    .maybeSingle();
  return Boolean(data);
}

/**
 * Batched run-dedup: which of these entityIds already have an automation_runs
 * row for this workflow? One `.in()` query per chunk of ids instead of one
 * probe per row. `sinceISO` narrows the dedup to runs created on/after that
 * instant — for workflows whose entity legitimately comes round again (a
 * certification is billed once per renewal cycle, not once ever).
 */
export async function existingRunEntityIds(
  admin: SupabaseClient,
  workflow: string,
  entityIds: string[],
  sinceISO?: string,
): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < entityIds.length; i += ID_CHUNK) {
    let q = admin
      .from("automation_runs")
      .select("entity_id")
      .eq("workflow", workflow)
      .in("entity_id", entityIds.slice(i, i + ID_CHUNK));
    if (sinceISO) q = q.gte("created_at", sinceISO);
    const { data } = await q;
    const rows = (Array.isArray(data) ? data : []) as { entity_id: string | null }[];
    for (const r of rows) if (r.entity_id) out.add(r.entity_id);
  }
  return out;
}

export interface SweepResult {
  scanned: number;
  dispatched: number;
}

interface SweepRow {
  id: string;
  /** Optional — sweeps over tables without member attribution use memberIdOf. */
  member_id?: string | null;
}

/**
 * Shared sweep driver: given the already-queried candidate rows, apply any
 * per-row pre-filter, dedup against existing runs in one batched query, and
 * dispatch whatever's left. Counting matches the per-sweep loops it replaced:
 * `scanned` is the raw row count, `dispatched` only what was handed off
 * (a `duplicate` outcome, where another evaluation got there first, is not counted).
 */
async function runSweep<R extends SweepRow>(
  admin: SupabaseClient,
  opts: {
    workflow: string;
    entityType: string;
    rows: R[];
    /** Optional member attribution override (defaults to row.member_id). */
    memberIdOf?: (row: R) => string | null;
    /** Return false to skip the row before the dedup check (cross-table probes live here). */
    preFilter?: (row: R) => boolean | Promise<boolean>;
    /**
     * Skip rows whose member account is deactivated. No run is recorded for
     * them, so the workflow picks the row up again if staff reactivate the
     * account. Set on every workflow that bills, nudges, or changes credentials.
     */
    skipDeactivated?: boolean;
    /** Only runs created on/after this instant count as "already processed". */
    dedupSinceISO?: string;
  },
): Promise<SweepResult> {
  const { workflow, entityType, rows, memberIdOf, preFilter, skipDeactivated, dedupSinceISO } = opts;
  const memberOf = (r: R): string | null => (memberIdOf ? memberIdOf(r) : (r.member_id ?? null));

  const deactivated = skipDeactivated
    ? await deactivatedMemberIds(admin, rows.map(memberOf))
    : new Set<string>();

  const candidates: R[] = [];
  for (const r of rows) {
    const memberId = memberOf(r);
    if (memberId && deactivated.has(memberId)) continue;
    if (preFilter && !(await preFilter(r))) continue;
    candidates.push(r);
  }

  const existing = await existingRunEntityIds(
    admin,
    workflow,
    candidates.map((r) => r.id),
    dedupSinceISO,
  );

  let dispatched = 0;
  for (const r of candidates) {
    if (existing.has(r.id)) continue;
    const outcome = await dispatch({
      workflow,
      entityType,
      entityId: r.id,
      memberId: memberOf(r),
    });
    // A concurrent sweep (or the write-time trigger) recorded this entity's run
    // first: nothing was handed off here, and it is not an error either.
    if (outcome?.status === "duplicate") continue;
    dispatched++;
  }
  return { scanned: rows.length, dispatched };
}

/** Dispatch every still-pending CEU record that hasn't been processed yet. */
export async function sweepCeuReview(admin: SupabaseClient): Promise<SweepResult> {
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("ceu_records")
      .select("id, member_id, status")
      .eq("status", "pending")
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, { workflow: "ceu_review", entityType: "ceu_record", rows });
}

/** Dispatch every unpaid invoice that's past the dunning grace window. */
export async function sweepDunning(admin: SupabaseClient): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - DUNNING_AGE_DAYS * DAY_MS).toISOString();
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("invoices")
      .select("id, member_id, status, created_at")
      .eq("status", "unpaid")
      .lt("created_at", cutoff)
      .order("id", { ascending: true })
      .range(from, to),
  );
  // Never nudge a deactivated account about money.
  return runSweep(admin, { workflow: "dunning", entityType: "invoice", rows, skipDeactivated: true });
}

/** Dispatch every active cert expiring within the renewal window (to bill it). */
export async function sweepInvoiceGeneration(admin: SupabaseClient): Promise<SweepResult> {
  const now = new Date();
  const windowEnd = new Date(now.getTime() + RENEWAL_WINDOW_DAYS * DAY_MS);
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("certifications")
      .select("id, member_id, status, expiration_date")
      .eq("status", "active")
      .gte("expiration_date", isoDate(now))
      .lte("expiration_date", isoDate(windowEnd))
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, {
    workflow: "invoice_generation",
    entityType: "certification",
    rows,
    skipDeactivated: true,
    // A certification is billed once per RENEWAL CYCLE, not once ever: only a
    // run from this renewal window counts as "already billed". (A lifetime
    // dedup would mean the cert is never invoiced again two years later.) The
    // create_invoice executor still refuses a duplicate unpaid invoice.
    dedupSinceISO: new Date(now.getTime() - (RENEWAL_WINDOW_DAYS + 1) * DAY_MS).toISOString(),
  });
}

/** Dispatch every in-review application still missing its required document. */
export async function sweepDocRequest(admin: SupabaseClient): Promise<SweepResult> {
  const appTypes = Object.keys(REQUIRED_DOC_BY_APP_TYPE);
  const rows = await fetchAllRows<{ id: string; member_id: string | null; app_type: string | null }>((from, to) =>
    admin
      .from("applications")
      .select("id, member_id, app_type, status")
      .in("status", ["submitted", "under_review"])
      .in("app_type", appTypes)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, {
    workflow: "doc_request",
    entityType: "application",
    rows,
    skipDeactivated: true,
    preFilter: async (r) => {
      const need = r.app_type ? REQUIRED_DOC_BY_APP_TYPE[r.app_type] : undefined;
      if (!need || !r.member_id) return false;
      return !(await docAlreadyCovered(admin, r.member_id, need));
    },
  });
}

/**
 * How far back the sweep looks for a paid payment whose own record still reads
 * unpaid. That state is left by a failed follow-up write in the payment
 * webhook, moments after the payment, so a recent window finds every new case
 * without reading the linked record of every payment ever taken.
 */
export const UNSETTLED_LINK_LOOKBACK_DAYS = 30;

type SweptPayment = { id: string; member_id: string | null; amount_cents: number | null; created_at?: string | null } & PaymentLinkFields;

/**
 * Which of these payments were made FOR a record (invoice / exam request /
 * reciprocity request) that still reads unpaid? Batched: the attached forms are
 * read by id in chunks, then the linked records by id in chunks per table —
 * never one query per payment. Only payments created on/after `sinceISO` are
 * considered. Anything that cannot be read is left out (a human, or the next
 * sweep, picks it up) rather than guessed at.
 */
export async function unsettledLinkedPaymentIds(
  admin: SupabaseClient,
  payments: SweptPayment[],
  sinceISO: string,
): Promise<Set<string>> {
  const since = Date.parse(sinceISO);
  const recent = payments.filter((pay) => {
    if (!pay.member_id || !pay.payment_submission_id || paymentTiedByOrigin(pay)) return false;
    const created = Date.parse(String(pay.created_at ?? ""));
    return Number.isFinite(created) && created >= since;
  });
  const out = new Set<string>();
  if (!recent.length) return out;

  // 1. The attached forms → which record each payment was made for.
  const submissionIds = Array.from(new Set(recent.map((pay) => pay.payment_submission_id as string)));
  const linkBySubmission = new Map<string, { type: UnsettledLink["type"]; id: string }>();
  for (let i = 0; i < submissionIds.length; i += ID_CHUNK) {
    const { data, error } = await admin
      .from("payment_submissions")
      .select("id,linked_record_type,linked_record_id")
      .in("id", submissionIds.slice(i, i + ID_CHUNK));
    if (error) continue;
    const rows = (Array.isArray(data) ? data : []) as { id?: string; linked_record_type?: string | null; linked_record_id?: string | null }[];
    for (const row of rows) {
      if (row.id && row.linked_record_id && isSettleableLinkType(row.linked_record_type)) {
        linkBySubmission.set(row.id, { type: row.linked_record_type, id: row.linked_record_id });
      }
    }
  }

  // 2. The linked records, one batched read per table.
  const idsByType = new Map<UnsettledLink["type"], Set<string>>();
  for (const link of Array.from(linkBySubmission.values())) {
    if (!idsByType.has(link.type)) idsByType.set(link.type, new Set());
    idsByType.get(link.type)?.add(link.id);
  }
  const records = new Map<string, LinkedRecordRow>();
  for (const [type, idSet] of Array.from(idsByType.entries())) {
    const ids = Array.from(idSet);
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const { data, error } = await admin
        .from(type)
        .select(LINKED_RECORD_COLUMNS[type])
        .in("id", ids.slice(i, i + ID_CHUNK));
      if (error) continue;
      const rows = (Array.isArray(data) ? data : []) as LinkedRecordRow[];
      for (const row of rows) if (row.id) records.set(`${type}:${row.id}`, row);
    }
  }

  // 3. Same test the rule applies (own member's record, still unpaid).
  for (const pay of recent) {
    const link = linkBySubmission.get(pay.payment_submission_id as string);
    if (!link) continue;
    if (unsettledLinkFromRow(link.type, records.get(`${link.type}:${link.id}`), pay.member_id)) out.add(pay.id);
  }
  return out;
}

/**
 * Dispatch every completed payment that still has something to reconcile:
 *   • a not-yet-tied payment with a same-amount unpaid invoice, and
 *   • a recent payment whose OWN linked record (invoice, exam request,
 *     reciprocity request) still reads unpaid — the rule heals or escalates it.
 */
export async function sweepPaymentReconciliation(admin: SupabaseClient): Promise<SweepResult> {
  // Unpaid invoices are the small side of the match: read them once, then only
  // probe the payments that could actually pay one (instead of one invoice
  // query per payment ever taken).
  const unpaid = await fetchAllRows<{ member_id: string | null; amount_cents: number | null }>((from, to) =>
    admin
      .from("invoices")
      .select("id, member_id, amount_cents, status")
      .eq("status", "unpaid")
      .order("id", { ascending: true })
      .range(from, to),
  );
  const open = new Set(
    unpaid
      .filter((i) => i.member_id && typeof i.amount_cents === "number")
      .map((i) => `${i.member_id}:${i.amount_cents}`),
  );

  const rows = await fetchAllRows<SweptPayment>((from, to) =>
    admin
      .from("payments")
      .select(`id, member_id, status, amount_cents, created_at, ${PAYMENT_LINK_COLUMNS}`)
      .in("status", PAID_PAYMENT_STATUSES)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const unsettled = await unsettledLinkedPaymentIds(
    admin,
    rows,
    new Date(Date.now() - UNSETTLED_LINK_LOOKBACK_DAYS * DAY_MS).toISOString(),
  );
  return runSweep(admin, {
    workflow: "payment_reconciliation",
    entityType: "payment",
    rows,
    preFilter: async (r) => {
      if (!r.member_id || typeof r.amount_cents !== "number" || r.amount_cents <= 0) return false;
      // Paid for a record that still shows unpaid: always worth a look, whether
      // or not the member happens to have a same-amount unpaid invoice.
      if (unsettled.has(r.id)) return true;
      // Otherwise only dispatch when at least one unpaid invoice matches the amount.
      if (!open.has(`${r.member_id}:${r.amount_cents}`)) return false;
      // Offline payments and payments already linked to an invoice, application
      // or exam request paid for that record — never match them to another invoice.
      return !(await paymentAlreadyTied(admin, r));
    },
  });
}

/**
 * Which of these applications already have a certification pointing back at
 * them (certifications.source_application_id, migration 049)? Staff set that
 * when they issue the certificate for an initial application, and "Approve
 * renewal" sets it when the fee was paid on the renewal application — either
 * way the credential work for that application is done.
 */
async function fulfilledApplicationIds(admin: SupabaseClient, applicationIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < applicationIds.length; i += ID_CHUNK) {
    const { data } = await admin
      .from("certifications")
      .select("source_application_id")
      .in("source_application_id", applicationIds.slice(i, i + ID_CHUNK));
    const rows = (Array.isArray(data) ? data : []) as { source_application_id?: string | null }[];
    for (const r of rows) if (r.source_application_id) out.add(r.source_application_id);
  }
  return out;
}

/**
 * Dispatch every RECENTLY approved initial/renewal application (paid-guard is
 * in the rule). The recency window keeps the first enable from walking years
 * of already-fulfilled approvals into the engine. Applications staff already
 * fulfilled by hand (a certification points at them) are skipped: there is
 * nothing left to issue or extend, and the rule would only raise a needless
 * escalation.
 */
export async function sweepCertificateIssuance(admin: SupabaseClient): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - ISSUANCE_RECENT_DAYS * DAY_MS).toISOString();
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("applications")
      .select("id, member_id, app_type, status, reviewed_at")
      .eq("status", "approved")
      .in("app_type", ISSUANCE_APP_TYPES)
      .gte("reviewed_at", cutoff)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const fulfilled = await fulfilledApplicationIds(admin, rows.map((r) => r.id));
  return runSweep(admin, {
    workflow: "certificate_issuance",
    entityType: "application",
    rows,
    skipDeactivated: true,
    preFilter: (r) => Boolean(r.member_id) && !fulfilled.has(r.id),
  });
}

/** Dispatch every pending reciprocity request (rule always escalates to a human). */
export async function sweepReciprocity(admin: SupabaseClient): Promise<SweepResult> {
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("reciprocity_requests")
      .select("id, member_id, status")
      .eq("status", "pending")
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, { workflow: "reciprocity", entityType: "reciprocity_request", rows });
}

/** Dispatch every submitted-and-pending registration awaiting account review. */
export async function sweepAccountApproval(admin: SupabaseClient): Promise<SweepResult> {
  const rows = await fetchAllRows<{ id: string; account_submitted_at: string | null }>((from, to) =>
    admin
      .from("profiles")
      .select("id, account_status, account_submitted_at")
      .eq("account_status", "pending")
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, {
    workflow: "account_approval",
    entityType: "profile",
    rows,
    memberIdOf: (r) => r.id,
    // Signup creates the profile already in 'pending'; only ONBOARDED profiles
    // (account_submitted_at stamped) are actually awaiting review.
    preFilter: (r) => Boolean(r.account_submitted_at),
  });
}

/** Dispatch every still-pending name change request. */
export async function sweepNameChange(admin: SupabaseClient): Promise<SweepResult> {
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("name_change_requests")
      .select("id, member_id, status")
      .eq("status", "pending")
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, { workflow: "name_change", entityType: "name_change_request", rows });
}

/** Dispatch every still-pending cert_sync application. */
export async function sweepCertSync(admin: SupabaseClient): Promise<SweepResult> {
  const rows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("applications")
      .select("id, member_id, app_type, status")
      .in("status", CERT_SYNC_PENDING_STATUSES)
      .eq("app_type", CERT_SYNC_APP_TYPE)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, {
    workflow: "cert_sync",
    entityType: "application",
    rows,
    skipDeactivated: true,
    preFilter: (r) => Boolean(r.member_id),
  });
}

/**
 * Dispatch recent inbound MEMBER messages for triage: portal composes
 * (`messages` rows with sender_role='member' not yet read by an admin) and
 * contact-form rows whose sender email matches a member profile.
 *
 * PRECEDENCE with sweepInboxFaq: the two sweeps partition contact_messages by
 * profile-email match — member match wins and is dispatched HERE; sweepInboxFaq
 * skips those rows. A message is therefore only ever processed by one workflow.
 * Contact rows staff already marked handled (migration 061) are left alone.
 */
export async function sweepInboxMember(admin: SupabaseClient): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - INBOX_RECENT_DAYS * DAY_MS).toISOString();

  // 1) Portal messages composed by members and still unread by admins.
  const portalRows = await fetchAllRows<{ id: string; member_id: string | null }>((from, to) =>
    admin
      .from("messages")
      .select("id, member_id, sender_role, is_read, created_at")
      .eq("sender_role", "member")
      .eq("is_read", false)
      .gte("created_at", cutoff)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const portalRes = await runSweep(admin, {
    workflow: "inbox_member",
    entityType: "message",
    rows: portalRows,
    preFilter: (r) => Boolean(r.member_id),
  });

  // 2) Contact-form submissions from a KNOWN member email (member match wins).
  const contactRows = await recentOpenContactMessages(admin, cutoff);
  // Resolve member attribution up front: rows without a profile-email match are
  // public senders — inbox_faq territory — and never reach the dedup check.
  const matched: { id: string; member_id: string }[] = [];
  for (const r of contactRows) {
    const memberId = await profileIdForEmail(admin, r.email);
    if (!memberId) continue; // public sender — inbox_faq territory
    matched.push({ id: r.id, member_id: memberId });
  }
  const contactRes = await runSweep(admin, {
    workflow: "inbox_member",
    entityType: "contact_message",
    rows: matched,
  });

  return {
    scanned: portalRows.length + contactRows.length,
    dispatched: portalRes.dispatched + contactRes.dispatched,
  };
}

/**
 * Recent contact-form rows that staff have NOT already marked handled in
 * /admin/inbox (contact_messages.handled_at, migration 061). A handled message
 * was dealt with by a person — it must never also get an automated reply.
 */
async function recentOpenContactMessages(
  admin: SupabaseClient,
  cutoffISO: string,
): Promise<{ id: string; email: string | null; handled_at?: string | null }[]> {
  const rows = await fetchAllRows<{ id: string; email: string | null; handled_at?: string | null }>((from, to) =>
    admin
      .from("contact_messages")
      .select("id, email, created_at, handled_at")
      .gte("created_at", cutoffISO)
      .is("handled_at", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  // Re-check in JS so a handled row can never slip through on a filter change.
  return rows.filter((r) => !r.handled_at);
}

/**
 * Dispatch recent PUBLIC contact-form submissions for FAQ auto-answer.
 * Skips any row whose sender email matches a member profile — those belong to
 * sweepInboxMember (precedence: member match wins), even when inbox_member is
 * currently disabled (the row stays visible to humans in /admin/inbox either
 * way; it must never get a generic public FAQ auto-reply). Rows staff already
 * marked handled are skipped too.
 *
 * IDEMPOTENCY: the engine's one-run-per-entity dedup (existingRunEntityIds in
 * runSweep) is what prevents a second reply email — never remove it.
 */
export async function sweepInboxFaq(admin: SupabaseClient): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - INBOX_RECENT_DAYS * DAY_MS).toISOString();
  const rows = await recentOpenContactMessages(admin, cutoff);
  return runSweep(admin, {
    workflow: "inbox_faq",
    entityType: "contact_message",
    rows,
    // contact_messages has no member_id — public senders dispatch with memberId null.
    memberIdOf: () => null,
    // member match wins → inbox_member
    preFilter: async (r) => !(await profileIdForEmail(admin, r.email)),
  });
}

/**
 * Dispatch every recent PAID paper-certificate order (print_request). The
 * product filter happens client-side on slug OR product_name so a row written
 * with only a description still matches; the recency window keeps the scan from
 * re-walking all history (rule + executor are marker-idempotent regardless).
 */
export async function sweepPrintRequest(admin: SupabaseClient): Promise<SweepResult> {
  const cutoff = new Date(Date.now() - PRINT_RECENT_DAYS * DAY_MS).toISOString();
  const rows = await fetchAllRows<{
    id: string;
    member_id: string | null;
    slug: string | null;
    product_name: string | null;
  }>((from, to) =>
    admin
      .from("payments")
      .select("id, member_id, slug, product_name, status, created_at")
      .eq("status", "paid")
      .gte("created_at", cutoff)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return runSweep(admin, {
    workflow: "print_request",
    entityType: "payment",
    rows,
    preFilter: (r) => Boolean(r.member_id) && isPrintProduct(r.slug, r.product_name),
  });
}

const SCANS: { workflow: string; run: (admin: SupabaseClient) => Promise<SweepResult> }[] = [
  { workflow: "ceu_review", run: sweepCeuReview },
  { workflow: "dunning", run: sweepDunning },
  { workflow: "invoice_generation", run: sweepInvoiceGeneration },
  { workflow: "doc_request", run: sweepDocRequest },
  { workflow: "payment_reconciliation", run: sweepPaymentReconciliation },
  { workflow: "certificate_issuance", run: sweepCertificateIssuance },
  { workflow: "reciprocity", run: sweepReciprocity },
  { workflow: "account_approval", run: sweepAccountApproval },
  { workflow: "name_change", run: sweepNameChange },
  { workflow: "cert_sync", run: sweepCertSync },
  { workflow: "print_request", run: sweepPrintRequest },
  // inbox_member is listed before inbox_faq to make the routing precedence
  // visible, though correctness doesn't depend on order: both sweeps partition
  // contact_messages by profile-email match (member match → inbox_member only).
  { workflow: "inbox_member", run: sweepInboxMember },
  { workflow: "inbox_faq", run: sweepInboxFaq },
  // refund_void has NO sweep — it is dispatched ad hoc on refund intent, and its
  // rule always escalates (registered in workflows/index.ts, never automated).
  // reminders has NO sweep either — the legacy reminder runner stays the engine;
  // the automation workflow only mirrors its sends into run history
  // (reminders-bridge.ts), so there is nothing for dispatch() to evaluate.
];

/**
 * Run all scan-based deterministic workflows. Each scan only runs when its
 * workflow is enabled (so a disabled workflow costs nothing). Honors the global
 * pause. Best-effort per workflow — one failing scan doesn't abort the others.
 */
export async function runAutomationSweep(): Promise<Record<string, unknown>> {
  const admin = createSupabaseAdminClient();
  if (await isGloballyPaused(admin)) return { paused: true };

  const out: Record<string, unknown> = {};
  for (const { workflow, run } of SCANS) {
    const cfg = await getWorkflowConfig(admin, workflow);
    if (!cfg?.enabled) {
      out[workflow] = { skipped: "disabled" };
      continue;
    }
    try {
      out[workflow] = await run(admin);
    } catch (err) {
      out[workflow] = { error: err instanceof Error ? err.message : "sweep_failed" };
    }
  }
  return out;
}
