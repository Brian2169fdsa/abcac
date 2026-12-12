// ABCAC — the rules behind "Approve renewal" (pure: no Supabase, no I/O).
//
// Approving a renewal moves ONE credential's expiration date forward by the
// renewal cycle of that credential's row in cert_schedules (Cert Schedules
// page). Nothing here is a hard-coded policy number: no schedule row means the
// renewal is refused until staff add one.
//
// The action (actions.ts) loads the rows and calls decideRenewal; the Renewals
// page calls the same functions to show, per credential, whether a fee is on
// file — so the screen and the action cannot disagree.

import { businessDate, businessToday, calendarDaysBetween } from "@/lib/admin-reports";
import { paymentAmounts } from "@/lib/payment-amounts";
import { applicationTypeForProduct } from "@/lib/portal-routing";
import { RENEWAL_WINDOW_DAYS } from "@/lib/renewals";
import { addMonths, findScheduleFor, type CertSchedule } from "@/lib/schedules";

/** admin_audit_log.action written for every approved renewal. */
export const RENEWAL_APPROVED_ACTION = "renewal_approved";

/** Shortest reason accepted with an override (long enough to mean something). */
export const MIN_OVERRIDE_REASON = 10;
export const MAX_OVERRIDE_REASON = 1000;

export interface RenewalCert {
  id: string;
  member_id: string;
  cert_type: string | null;
  cert_number?: string | null;
  status: string | null;
  expiration_date: string | null;
  source_application_id?: string | null;
}

export interface RenewalPaymentRow {
  id: string;
  member_id?: string | null;
  slug?: string | null;
  product_name?: string | null;
  amount_cents?: number | null;
  refunded_cents?: number | null;
  status?: string | null;
  credential_level?: string | null;
  application_id?: string | null;
  stripe_event_id?: string | null;
  created_at?: string | null;
}

export interface RenewalInvoiceRow {
  id: string;
  member_id?: string | null;
  invoice_number?: string | null;
  description?: string | null;
  amount_cents?: number | null;
  refunded_cents?: number | null;
  status?: string | null;
  paid_at?: string | null;
  created_at?: string | null;
}

export interface RenewalApplicationRow {
  id: string;
  member_id?: string | null;
  app_type?: string | null;
  cert_type?: string | null;
  status?: string | null;
}

/** One earlier approval, read back from admin_audit_log.details. */
export interface PriorApproval {
  certificationId: string | null;
  newExpiration: string | null;
  feeRef: string | null;
  approvedAt: string | null;
}

/** A renewal fee on file that an approval can rest on. */
export interface RenewalFee {
  /** "payment:<id>" or "invoice:<id>" — stored on the approval so it is used once. */
  ref: string;
  label: string;
  amountCents: number;
  /** Arizona calendar date the money was recorded. */
  paidOn: string | null;
  /** The renewal application this fee was paid on, when there is one. */
  applicationId: string | null;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Whether a renewal application's credential names this credential. The
 * counselor recertification packet is one form for three credentials and is
 * stored as "CAC/CADAC/AADC" (form-library.ts, renewal:counselor), so it names
 * each of them; every other packet names exactly one.
 */
export const applicationNames = (applicationCertType: string | null | undefined, certType: string | null | undefined) =>
  (applicationCertType ?? "").split("/").some((part) => part.trim() !== "" && same(part, certType));

const OFFLINE_INVOICE_PREFIX = "offline:invoice:";

/** Read the approvals back out of admin_audit_log rows. */
export function priorApprovalsFromAudit(
  rows: readonly { target_id?: string | null; created_at?: string | null; details?: unknown }[],
): PriorApproval[] {
  return rows.map((row) => {
    const d = (row.details && typeof row.details === "object" ? row.details : {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      certificationId: row.target_id ?? null,
      newExpiration: text(d.new_expiration),
      feeRef: text(d.fee_ref),
      approvedAt: row.created_at ?? null,
    };
  });
}

/**
 * The renewal fees on file for this credential that have not been used by an
 * earlier approval, oldest first. A fee counts when ALL of these hold:
 *   • money is still held on it (payment-amounts.ts: paid or partly refunded —
 *     a refunded, disputed or failed row is not a fee);
 *   • it is a renewal fee: a payment for the catalog renewal product, a payment
 *     on this member's renewal application for this credential, or an invoice
 *     whose description says "renewal";
 *   • it does not name a different credential (the payment's credential, or the
 *     renewal application's);
 *   • it was recorded in the cycle being renewed — on or after the day one
 *     cycle before the current expiration date — so last cycle's fee cannot
 *     renew this cycle;
 *   • no earlier approval used it.
 */
export function availableRenewalFees(args: {
  cert: RenewalCert;
  cycleMonths: number;
  payments: readonly RenewalPaymentRow[];
  invoices: readonly RenewalInvoiceRow[];
  applications: readonly RenewalApplicationRow[];
  priorApprovals: readonly PriorApproval[];
}): RenewalFee[] {
  const { cert } = args;
  const used = new Set(args.priorApprovals.map((a) => a.feeRef).filter((ref): ref is string => Boolean(ref)));
  const cycleStart = cert.expiration_date ? addMonths(cert.expiration_date.slice(0, 10), -args.cycleMonths) : null;
  const inCycle = (paidOn: string | null) => !cycleStart || (paidOn != null && paidOn >= cycleStart);

  const renewalApps = args.applications.filter((a) => a.member_id === cert.member_id && a.app_type === "renewal");
  const appsForCert = new Set(renewalApps.filter((a) => !a.cert_type || applicationNames(a.cert_type, cert.cert_type)).map((a) => a.id));
  const appsForOtherCert = new Set(renewalApps.filter((a) => a.cert_type && !applicationNames(a.cert_type, cert.cert_type)).map((a) => a.id));

  const fees: RenewalFee[] = [];
  const invoiceIdsOnPayments = new Set<string>();

  for (const p of args.payments) {
    if (p.member_id !== cert.member_id) continue;
    const key = p.stripe_event_id ?? "";
    // A check recorded against an invoice: the invoice below is the same money.
    if (key.startsWith(OFFLINE_INVOICE_PREFIX)) {
      invoiceIdsOnPayments.add(key.slice(OFFLINE_INVOICE_PREFIX.length));
      continue;
    }
    const collected = paymentAmounts(p).collectedCents;
    if (collected <= 0) continue;
    if (p.application_id && appsForOtherCert.has(p.application_id)) continue;
    const onApplication = Boolean(p.application_id && appsForCert.has(p.application_id));
    const renewalProduct = Boolean(p.slug && applicationTypeForProduct(p.slug) === "renewal");
    if (!onApplication && !renewalProduct) continue;
    if (!onApplication && p.credential_level && !same(p.credential_level, cert.cert_type)) continue;
    const paidOn = businessDate(p.created_at);
    if (!inCycle(paidOn)) continue;
    const ref = `payment:${p.id}`;
    if (used.has(ref)) continue;
    fees.push({ ref, label: p.product_name || "Renewal fee", amountCents: collected, paidOn, applicationId: onApplication ? p.application_id ?? null : null });
  }

  for (const inv of args.invoices) {
    if (inv.member_id !== cert.member_id) continue;
    if (!(inv.description ?? "").toLowerCase().includes("renewal")) continue;
    const collected = paymentAmounts(inv).collectedCents;
    if (collected <= 0) continue;
    const paidOn = businessDate(inv.paid_at ?? inv.created_at);
    if (!inCycle(paidOn)) continue;
    const ref = `invoice:${inv.id}`;
    if (used.has(ref)) continue;
    fees.push({ ref, label: `Invoice ${inv.invoice_number ?? ""}`.trim() + (inv.description ? ` — ${inv.description}` : ""), amountCents: collected, paidOn, applicationId: null });
  }

  return fees.sort((a, b) => (a.paidOn ?? "").localeCompare(b.paidOn ?? ""));
}

/** An application the member has submitted and staff have not yet decided. */
export function isOpenApplicationStatus(status: string | null | undefined): boolean {
  return status == null || status === "submitted" || status === "under_review";
}

/**
 * Which of the member's renewal applications an approval of this credential
 * settles, so it stops reading "Submitted / fee not recorded" to the member
 * after the credential has been renewed.
 *
 *   • The fee was paid ON a renewal application: that application (when it is
 *     still open). Other open renewal applications for the credential are left
 *     alone and reported.
 *   • The fee came another way (a separately created invoice, the catalog
 *     product, or an override): the member's open renewal application naming
 *     THIS credential — but only when there is exactly one. Several open
 *     applications for the same credential are all left alone and reported:
 *     staff decide which one this renewal answers.
 * Drafts (never submitted) and decided applications are never touched, nor is
 * an application that names another credential or none.
 */
export function renewalApplicationToClose(args: {
  cert: RenewalCert;
  applications: readonly RenewalApplicationRow[];
  /** RenewalFee.applicationId of the fee this approval rests on, if any. */
  feeApplicationId?: string | null;
}): { close: RenewalApplicationRow | null; leftOpen: RenewalApplicationRow[] } {
  const { cert } = args;
  const open = args.applications.filter(
    (a) => a.member_id === cert.member_id && a.app_type === "renewal" && isOpenApplicationStatus(a.status),
  );
  const forCredential = open.filter((a) => Boolean(a.cert_type) && applicationNames(a.cert_type, cert.cert_type));
  if (args.feeApplicationId) {
    const paidOn = open.find((a) => a.id === args.feeApplicationId) ?? null;
    return { close: paidOn, leftOpen: forCredential.filter((a) => a.id !== args.feeApplicationId) };
  }
  if (forCredential.length === 1) return { close: forCredential[0], leftOpen: [] };
  return { close: null, leftOpen: forCredential };
}

export type RenewalRefusal =
  | "not_renewable"
  | "no_expiration"
  | "no_schedule"
  | "already_renewed"
  | "fee_unpaid"
  | "reason_required";

export type RenewalDecision =
  | {
      ok: true;
      previousExpiration: string;
      newExpiration: string;
      cycleMonths: number;
      /** The fee this approval uses; null when staff overrode the unpaid check. */
      fee: RenewalFee | null;
      overrideUnpaid: boolean;
      overrideReason: string | null;
      /** True when the credential was past its expiration date when approved. */
      late: boolean;
    }
  | { ok: false; error: RenewalRefusal; message: string };

/**
 * Decide one renewal. Refuses when:
 *   • the credential is not active or expired (revoked and the like are not renewed here);
 *   • it has no expiration date, or its type has no row in cert_schedules;
 *   • it was already renewed for this cycle (an approval on file set the
 *     current expiration date and the credential is not yet back inside the
 *     renewal window) — an override does not lift this;
 *   • no unused renewal fee is on file, unless staff ticked the override AND
 *     gave a reason.
 * The new date is the schedule's cycle added to the current expiration date —
 * or to today (Arizona) when the credential has already expired, the same rule
 * the automated renewal uses (certificate-issuance.ts).
 */
export function decideRenewal(args: {
  cert: RenewalCert;
  schedules: readonly CertSchedule[];
  payments: readonly RenewalPaymentRow[];
  invoices: readonly RenewalInvoiceRow[];
  applications: readonly RenewalApplicationRow[];
  priorApprovals: readonly PriorApproval[];
  overrideUnpaid?: boolean;
  overrideReason?: string | null;
  now?: Date;
}): RenewalDecision {
  const { cert } = args;
  const now = args.now ?? new Date();
  const credential = cert.cert_type ?? "credential";

  if (cert.status !== "active" && cert.status !== "expired") {
    return { ok: false, error: "not_renewable", message: `This ${credential} credential is ${(cert.status ?? "not active").replace(/_/g, " ")}, so it cannot be renewed here. Change its status on the member's record first if that is wrong.` };
  }
  const previous = (cert.expiration_date ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(previous)) {
    return { ok: false, error: "no_expiration", message: `This ${credential} credential has no expiration date. Set one on the member's record before renewing it.` };
  }
  const schedule = findScheduleFor([...args.schedules], cert.cert_type);
  const cycleMonths = schedule?.renewal_cycle_months;
  if (!schedule || typeof cycleMonths !== "number" || !Number.isInteger(cycleMonths) || cycleMonths <= 0) {
    return { ok: false, error: "no_schedule", message: `There is no renewal schedule for ${credential}. Add one on the Cert Schedules page, then approve the renewal.` };
  }

  const today = businessToday(now);
  const daysLeft = calendarDaysBetween(today, previous);
  const sameCycle = args.priorApprovals.find((a) => a.certificationId === cert.id && a.newExpiration === previous);
  if (sameCycle && daysLeft > RENEWAL_WINDOW_DAYS) {
    return {
      ok: false,
      error: "already_renewed",
      message: `This ${credential} renewal was already approved${sameCycle.approvedAt ? ` on ${businessDate(sameCycle.approvedAt)}` : ""}. The credential now expires on ${previous}; it cannot be renewed again until it is within ${RENEWAL_WINDOW_DAYS} days of that date.`,
    };
  }

  const fees = availableRenewalFees({ cert, cycleMonths, payments: args.payments, invoices: args.invoices, applications: args.applications, priorApprovals: args.priorApprovals });
  const fee = fees[0] ?? null;
  const overrideUnpaid = !fee && args.overrideUnpaid === true;
  const reason = (args.overrideReason ?? "").trim();
  if (!fee) {
    if (args.overrideUnpaid !== true) {
      return { ok: false, error: "fee_unpaid", message: `No renewal fee is on file for this ${credential} credential for this cycle. Record the check or money order first. To approve without a fee, tick the override box and give the reason.` };
    }
    if (reason.length < MIN_OVERRIDE_REASON) {
      return { ok: false, error: "reason_required", message: `Give the reason for approving without a renewal fee (at least ${MIN_OVERRIDE_REASON} characters). It is kept in the audit log.` };
    }
    if (reason.length > MAX_OVERRIDE_REASON) {
      return { ok: false, error: "reason_required", message: `Keep the reason under ${MAX_OVERRIDE_REASON} characters.` };
    }
  }

  const late = daysLeft < 0;
  const newExpiration = addMonths(late ? today : previous, cycleMonths);
  return { ok: true, previousExpiration: previous, newExpiration, cycleMonths, fee, overrideUnpaid, overrideReason: overrideUnpaid ? reason : null, late };
}
