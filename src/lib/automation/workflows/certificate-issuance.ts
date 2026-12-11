// ABCAC — certificate_issuance deterministic rule (zero-model, hard paid-guard).
//
// Approved application → credential effect, but ONLY behind the M3 paid-guard:
// an approved application with no money behind it always escalates ("approved
// but unpaid"), never issues. For a paid RENEWAL with an active certification,
// auto-extend the expiration by that credential's renewal cycle (its row in
// cert_schedules — never a hard-coded number; no row means a human decides)
// from max(today, current expiration).
// For a paid INITIAL certification, escalate anyway — minting a brand-new cert
// number is a human ceremony for now, so the engine never inserts
// certifications rows; it just tees the work up ("ready to issue").
//
// The sweep pre-filters to recently approved initial/renewal applications; this
// rule re-validates state, runs the paid-guard, and stages at most one
// extension — of the certification the application names, and only when the
// money arrived during that certification's current term (so one payment can
// never buy two extensions, and a deactivated account is never touched). A
// renewal staff already approved on the Renewals page (a `renewal_approved`
// audit entry for this term, or the certification already pointing at this
// application) is never extended a second time.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DispatchInput, RuleResult } from "../types";
import { businessToday } from "@/lib/admin-reports";
import { addMonths, findScheduleFor, type CertSchedule } from "@/lib/schedules";
import { PAID_PAYMENT_STATUSES } from "./payment-reconciliation";
import { DEACTIVATED_ANOMALY, isMemberDeactivated } from "../member-status";

export const CERTIFICATE_ISSUANCE_RULE_VERSION = "certissue-3";

/**
 * admin_audit_log.action the Renewals page writes when staff approve a renewal.
 * The automated extension (`extend_certification`, ../registry.ts) writes the
 * same action in the same shape, so either side recognises the other's work.
 */
export const RENEWAL_APPROVED_ACTION = "renewal_approved";

/** Application types this workflow handles (anything else is ignored). */
// The digital packet workflows (src/lib/form-library.ts) write app_type
// "initial"; older/imported rows use "initial_certification". Accept both so
// the issuance sweep sees every initial packet.
export const ISSUANCE_APP_TYPES = ["initial", "initial_certification", "renewal"];

/**
 * Sweep window — only applications approved (reviewed_at) this recently are
 * considered. Keeps the first enable from re-walking years of approvals that
 * staff already fulfilled by hand.
 */
export const ISSUANCE_RECENT_DAYS = 90;

/** Paid invoices scanned for a renewal line item (description match in TS). */
const PAID_INVOICE_SCAN_LIMIT = 50;

/** Active certifications fetched per member (more than one needs a type match). */
const ACTIVE_CERT_SCAN_LIMIT = 20;

interface AppRow {
  id: string;
  member_id: string | null;
  app_type: string | null;
  status: string | null;
  cert_type: string | null;
}

interface CertRow {
  id: string;
  member_id: string | null;
  status: string | null;
  cert_type: string | null;
  expiration_date: string | null;
  source_application_id?: string | null;
}

/** The calendar date (YYYY-MM-DD) of a stored expiration, or null when unusable. */
function expirationDay(expiration: string | null | undefined): string | null {
  const day = (expiration ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) ? day : null;
}

/**
 * The credential's renewal cycle in months from cert_schedules, or null when
 * there is no usable row for it (the rule then escalates: the length of a
 * renewal is board policy, never a default in code).
 */
export function renewalCycleMonths(schedules: readonly CertSchedule[], certType: string | null | undefined): number | null {
  const months = findScheduleFor([...schedules], certType)?.renewal_cycle_months;
  return typeof months === "number" && Number.isInteger(months) && months > 0 ? months : null;
}

/**
 * New expiration: `cycleMonths` from max(today, current expiration) — the same
 * rule "Approve renewal" uses (renewals/renewal-approval.ts). "Today" is the
 * Arizona business date.
 */
export function renewalTargetExpiration(currentExpiration: string | null, cycleMonths: number, now = new Date()): string {
  const today = businessToday(now);
  const cur = expirationDay(currentExpiration);
  return addMonths(cur && cur > today ? cur : today, cycleMonths);
}

/**
 * Start of the certification's CURRENT term: one renewal cycle before its
 * expiration. Money that arrived before this paid for an EARLIER term (the
 * certification has been extended since), so it can never justify another
 * extension. Null when the expiration is missing/unparseable.
 */
export function currentTermStart(expiration: string | null, cycleMonths: number): number | null {
  const day = expirationDay(expiration);
  if (!day) return null;
  return Date.parse(addMonths(day, -cycleMonths));
}

/** One piece of evidence that the renewal was paid for. */
export interface RenewalPayment {
  via: "invoice" | "payment";
  /** When the money arrived (invoice paid_at, else created_at). Null = unknown. */
  at: number | null;
  /** Invoice description (invoice evidence only) — names the credential billed. */
  description: string | null;
}

const parseTs = (v: string | null | undefined): number | null => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : t;
};

/**
 * M3 paid-guard evidence — everything that says the member has money behind the
 * application: PAID invoices whose description mentions "renewal", and
 * completed payments recorded against this application id. Only fully settled
 * money counts: a refunded, partially refunded, disputed or failed payment or
 * invoice carries another status (migration 057) and is never returned.
 */
export async function renewalPayments(
  admin: SupabaseClient,
  memberId: string,
  applicationId: string,
): Promise<RenewalPayment[]> {
  const out: RenewalPayment[] = [];

  const { data: invData } = await admin
    .from("invoices")
    .select("id,description,paid_at,created_at,stripe_payment_intent")
    .eq("member_id", memberId)
    .eq("status", "paid")
    .order("created_at", { ascending: false })
    .limit(PAID_INVOICE_SCAN_LIMIT);
  const invoices =
    (invData as {
      description: string | null;
      paid_at?: string | null;
      created_at?: string | null;
      stripe_payment_intent?: string | null;
    }[] | null) ?? [];
  for (const i of invoices) {
    if (!(i.description ?? "").toLowerCase().includes("renewal")) continue;
    // An invoice closed by payment_reconciliation carries the Checkout Session
    // id ("cs_…") instead of a payment intent. The refund webhook now follows
    // that reference back to the invoice too (linkedInvoiceIds in
    // src/app/api/stripe/webhook/route.ts), so a refunded invoice normally no
    // longer reads "paid". This check stays as a second line of defence for an
    // invoice whose refund predates that link or whose webhook never arrived:
    // the payment row is the record of whether the money is still held.
    const ref = (i.stripe_payment_intent ?? "").trim();
    if (ref.startsWith("cs_")) {
      const { data: settled } = await admin
        .from("payments")
        .select("id,status")
        .eq("stripe_session_id", ref)
        .limit(1)
        .maybeSingle();
      const status = (settled as { status?: string | null } | null)?.status ?? null;
      if (!status || !PAID_PAYMENT_STATUSES.includes(status)) continue;
    }
    out.push({ via: "invoice", at: parseTs(i.paid_at) ?? parseTs(i.created_at), description: i.description });
  }

  const { data: payData } = await admin
    .from("payments")
    .select("id,created_at")
    .eq("application_id", applicationId)
    .in("status", PAID_PAYMENT_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const pay = payData as { created_at?: string | null } | null;
  if (pay) out.push({ via: "payment", at: parseTs(pay.created_at), description: null });

  return out;
}

export async function certificateIssuanceRule(
  admin: SupabaseClient,
  input: DispatchInput,
): Promise<RuleResult | null> {
  if (!input.entityId) return null;

  const { data } = await admin
    .from("applications")
    .select("id,member_id,app_type,status,cert_type")
    .eq("id", input.entityId)
    .maybeSingle();
  const app = data as AppRow | null;
  if (!app || !app.member_id) return null;
  // Re-validate: only act on a still-approved initial/renewal application.
  if (app.status !== "approved") return null;
  if (!ISSUANCE_APP_TYPES.includes(app.app_type ?? "")) return null;

  const label = (app.app_type as string).replace(/_/g, " ");
  const escalate = (anomaly: string | null, summary: string): RuleResult => ({
    decisive: true,
    tier: "escalate",
    ruleVersion: CERTIFICATE_ISSUANCE_RULE_VERSION,
    ...(anomaly ? { anomalies: [anomaly] } : {}),
    summary,
  });

  // A deactivated account never has its credential changed by automation.
  if (await isMemberDeactivated(admin, app.member_id)) {
    return escalate(
      DEACTIVATED_ANOMALY,
      `Application (${label}) is approved but the member's account is deactivated — no automated credential change; review manually.`,
    );
  }

  // M3 — no credential effect without money behind it. Ever.
  const payments = await renewalPayments(admin, app.member_id, app.id);
  if (payments.length === 0) {
    return escalate(
      "approved_unpaid",
      `Application (${label}) approved but unpaid — no paid invoice or completed payment found.`,
    );
  }

  // ONLY a renewal extends an existing certification. Every initial packet
  // ("initial" from the digital forms, "initial_certification" on older rows)
  // is paid + approved, but a new cert number is assigned by a human.
  if (app.app_type !== "renewal") {
    return escalate(
      null,
      `Initial certification (${app.cert_type ?? "unspecified type"}) approved and paid — ready to issue; needs cert number assignment.`,
    );
  }

  // Renewal — extend the member's active certification of the SAME credential.
  const { data: certData } = await admin
    .from("certifications")
    .select("id,member_id,status,cert_type,expiration_date,source_application_id")
    .eq("member_id", app.member_id)
    .eq("status", "active")
    .order("expiration_date", { ascending: false })
    .limit(ACTIVE_CERT_SCAN_LIMIT);
  const active = (Array.isArray(certData) ? certData : certData ? [certData] : []) as CertRow[];
  if (active.length === 0) {
    return escalate(
      "no_active_certification",
      "Renewal approved and paid but the member has no active certification to extend — review manually.",
    );
  }

  const wanted = (app.cert_type ?? "").trim().toLowerCase();
  const sameType = wanted ? active.filter((c) => (c.cert_type ?? "").trim().toLowerCase() === wanted) : [];
  // One active certification and no credential named on the application is
  // unambiguous; anything else must match the application's credential exactly.
  const cert = sameType.length === 1 ? sameType[0] : !wanted && active.length === 1 ? active[0] : null;
  if (!cert) {
    return escalate(
      "ambiguous_certification",
      `Renewal approved and paid, but it is not clear which certification it renews ` +
        `(application credential: ${app.cert_type ?? "not stated"}; active: ` +
        `${active.map((c) => c.cert_type ?? "?").join(", ")}) — extend manually.`,
    );
  }

  // The money must belong to THIS term. Without an expiration there is no term
  // to check against, and a payment from before the term started already
  // bought an earlier extension (or staff extended the certification by hand).
  const credentialName = cert.cert_type ?? "certification";
  const expiration = expirationDay(cert.expiration_date);
  if (!expiration) {
    return escalate(
      "no_expiration_on_record",
      `Renewal approved and paid, but the ${credentialName} has no expiration date on record — extend manually.`,
    );
  }

  // How long a renewal lasts is this credential's row in cert_schedules. No
  // row (or an unreadable table) means staff decide — never a default.
  const { data: scheduleData, error: scheduleError } = await admin
    .from("cert_schedules")
    .select("credential_type,renewal_cycle_months");
  const cycleMonths = scheduleError
    ? null
    : renewalCycleMonths((Array.isArray(scheduleData) ? scheduleData : []) as CertSchedule[], cert.cert_type);
  if (cycleMonths === null) {
    return escalate(
      "no_renewal_schedule",
      `Renewal approved and paid, but there is no renewal schedule for ${credentialName} (Cert Schedules page), ` +
        `so the new expiration date cannot be worked out — add the schedule, then approve the renewal on the Renewals page.`,
    );
  }
  const termStart = Date.parse(addMonths(expiration, -cycleMonths));

  // Staff may already have approved this renewal by hand (Renewals page). That
  // writes a `renewal_approved` audit entry and, when the fee was paid on the
  // application, points the certification at it. Either one means the
  // extension is done: doing it again would add a second cycle.
  const alreadyApproved = (when: string | null) =>
    escalate(
      "renewal_already_approved",
      `Renewal approved and paid, and staff already approved this ${credentialName} renewal` +
        `${when ? ` on ${when}` : ""} — it now expires ${expiration}. No automated extension; nothing further is needed unless that is wrong.`,
    );
  if (cert.source_application_id && cert.source_application_id === app.id) return alreadyApproved(null);
  const { data: auditData, error: auditError } = await admin
    .from("admin_audit_log")
    .select("target_id,created_at,details")
    .eq("action", RENEWAL_APPROVED_ACTION)
    .eq("target_id", cert.id);
  if (auditError) {
    return escalate(
      "renewal_history_unreadable",
      `Renewal approved and paid, but the record of earlier ${credentialName} renewals could not be read — extend manually after checking it was not already renewed.`,
    );
  }
  const approvals = (Array.isArray(auditData) ? auditData : []) as { created_at?: string | null; details?: unknown }[];
  const thisTerm = approvals.find((row) => {
    const details = (row.details && typeof row.details === "object" ? row.details : {}) as Record<string, unknown>;
    if (typeof details.new_expiration === "string" && details.new_expiration.slice(0, 10) === expiration) return true;
    const at = parseTs(row.created_at);
    return at !== null && at >= termStart;
  });
  if (thisTerm) return alreadyApproved((thisTerm.created_at ?? "").slice(0, 10) || null);
  const certType = (cert.cert_type ?? "").trim().toLowerCase();
  const usable = payments.filter((p) => {
    if (p.at === null || p.at < termStart) return false;
    // With more than one active credential, a renewal INVOICE only counts when
    // it names this credential — it may have been issued for another one.
    if (p.via === "invoice" && active.length > 1) {
      return Boolean(certType) && (p.description ?? "").toLowerCase().includes(certType);
    }
    return true;
  });
  if (usable.length === 0) {
    return escalate(
      "renewal_payment_not_for_this_term",
      `Renewal approved, but the only payment on record does not clearly pay for this renewal of the ` +
        `${cert.cert_type ?? "certification"} (it predates the current term, or names another credential) — ` +
        `the certification may already have been extended; review manually.`,
    );
  }

  const target = renewalTargetExpiration(expiration, cycleMonths);
  return {
    decisive: true,
    tier: "auto",
    ruleVersion: CERTIFICATE_ISSUANCE_RULE_VERSION,
    action: {
      handler: "extend_certification",
      args: {
        certId: cert.id,
        memberId: app.member_id,
        // The renewal application being fulfilled (= the run's entity): the
        // executor points the certification at it and names it in the audit entry.
        applicationId: app.id,
        targetExpiration: target,
        cycleMonths,
      },
    },
    summary: `Renewal approved and paid — extending ${credentialName} by its ${cycleMonths}-month cycle to ${target}.`,
  };
}
