"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { sendEmail } from "@/lib/email";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBusinessDate } from "@/lib/admin-reports";
import type { CertSchedule } from "@/lib/schedules";
import { siteConfig } from "@/lib/site-config";
import {
  decideRenewal,
  priorApprovalsFromAudit,
  RENEWAL_APPROVED_ACTION,
  type RenewalApplicationRow,
  type RenewalCert,
  type RenewalInvoiceRow,
  type RenewalPaymentRow,
} from "./renewal-approval";

// "Approve renewal" — the one staff action that renews a credential.
//
// Same shape as the other staff actions (members/[id]/cert-actions.ts): the
// caller's portal_role is RE-READ from the cookie session and gated with
// isAdminRole, the write goes through the service-role client scoped by id AND
// member_id, and an admin_audit_log row records it. All the rules (which fee
// counts, when it is refused, what the new date is) live in
// ./renewal-approval.ts so they can be tested without a database.
//
// The audit row is more than a record here: it is how a second approval of the
// same cycle, and a second use of the same fee, are recognised.

export interface ApproveRenewalInput {
  certificationId: string;
  memberId: string;
  /** Staff ticked "approve without a recorded renewal fee". */
  overrideUnpaid?: boolean;
  /** Why — required with the override, kept in the audit log. */
  overrideReason?: string | null;
}

export type ApproveRenewalResult =
  | { ok: true; previousExpiration: string; newExpiration: string; warning?: string }
  | { ok: false; error: string; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (error: string, message: string): ApproveRenewalResult => ({ ok: false, error, message });

export async function approveRenewal(input: ApproveRenewalInput): Promise<ApproveRenewalResult> {
  if (!input || typeof input !== "object") return fail("bad_request", "That request is not valid.");
  const { certificationId, memberId } = input;
  if (typeof certificationId !== "string" || !UUID.test(certificationId) || typeof memberId !== "string" || !UUID.test(memberId)) {
    return fail("bad_request", "That credential could not be identified. Reload the page and try again.");
  }
  if (input.overrideReason != null && typeof input.overrideReason !== "string") return fail("bad_request", "That request is not valid.");

  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return fail("unauthorized", "Your session has expired. Sign in again.");
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return fail("forbidden", "You do not have permission to approve renewals.");

  const admin = createSupabaseAdminClient();

  const { data: certData, error: certError } = await admin
    .from("certifications")
    .select("id,member_id,cert_type,cert_number,status,expiration_date,source_application_id")
    .eq("id", certificationId)
    .eq("member_id", memberId)
    .maybeSingle();
  if (certError) return fail("load_failed", `The credential could not be loaded: ${certError.message}`);
  const cert = certData as RenewalCert | null;
  if (!cert) return fail("not_found", "That credential was not found for this member.");

  // Everything the decision reads. A failed read refuses the renewal: guessing
  // "no fee" or "never approved" from a failed query would be wrong either way.
  const [schedulesRes, paymentsRes, invoicesRes, applicationsRes, auditRes] = await Promise.all([
    admin.from("cert_schedules").select("credential_type,renewal_cycle_months,ceu_total_required,ceu_ethics_required,ceu_cultural_required,grace_period_days"),
    admin.from("payments").select("*").eq("member_id", memberId),
    admin.from("invoices").select("*").eq("member_id", memberId),
    admin.from("applications").select("id,member_id,app_type,cert_type,status").eq("member_id", memberId).eq("app_type", "renewal"),
    admin
      .from("admin_audit_log")
      .select("target_id,created_at,details")
      .eq("action", RENEWAL_APPROVED_ACTION)
      .eq("details->>member_id", memberId),
  ]);
  const readError = schedulesRes.error ?? paymentsRes.error ?? invoicesRes.error ?? applicationsRes.error ?? auditRes.error;
  if (readError) return fail("load_failed", `The renewal could not be checked: ${(readError as { message?: string }).message ?? "a record could not be read"}. Nothing was changed.`);

  const decision = decideRenewal({
    cert,
    schedules: (schedulesRes.data ?? []) as CertSchedule[],
    payments: (paymentsRes.data ?? []) as RenewalPaymentRow[],
    invoices: (invoicesRes.data ?? []) as RenewalInvoiceRow[],
    applications: (applicationsRes.data ?? []) as RenewalApplicationRow[],
    priorApprovals: priorApprovalsFromAudit((auditRes.data ?? []) as { target_id?: string | null; created_at?: string | null; details?: unknown }[]),
    overrideUnpaid: input.overrideUnpaid === true,
    overrideReason: input.overrideReason ?? null,
  });
  if (!decision.ok) return decision;

  // Compare-and-set on the expiration date that was read: two staff clicking at
  // once (or a double click) cannot both extend the credential. An expired
  // credential becomes active again. When the fee was paid on a renewal
  // application, the credential points at that application, which marks it as
  // fulfilled (migration 049) so it stops showing as "needs a certificate".
  const patch: Record<string, unknown> = { expiration_date: decision.newExpiration };
  if (cert.status !== "active") patch.status = "active";
  if (decision.fee?.applicationId) patch.source_application_id = decision.fee.applicationId;
  const { data: changed, error: writeError } = await admin
    .from("certifications")
    .update(patch)
    .eq("id", certificationId)
    .eq("member_id", memberId)
    .eq("expiration_date", cert.expiration_date)
    .select("id");
  if (writeError) return fail("write_failed", `The renewal could not be saved: ${writeError.message}`);
  if (!changed || (changed as unknown[]).length === 0) {
    return fail("changed", "This credential changed while you were working (someone may have just renewed it). Reload the page and check its expiration date.");
  }

  let warning: string | undefined;
  const { error: auditError } = await admin.from("admin_audit_log").insert({
    admin_id: user.id,
    action: RENEWAL_APPROVED_ACTION,
    target_table: "certifications",
    target_id: certificationId,
    details: {
      member_id: memberId,
      cert_type: cert.cert_type,
      cert_number: cert.cert_number ?? null,
      previous_expiration: decision.previousExpiration,
      new_expiration: decision.newExpiration,
      cycle_months: decision.cycleMonths,
      previous_status: cert.status,
      late: decision.late,
      fee_ref: decision.fee?.ref ?? null,
      fee_amount_cents: decision.fee?.amountCents ?? null,
      fee_paid_on: decision.fee?.paidOn ?? null,
      renewal_application_id: decision.fee?.applicationId ?? null,
      previous_source_application_id: cert.source_application_id ?? null,
      override_unpaid: decision.overrideUnpaid,
      override_reason: decision.overrideReason,
    },
  });
  if (auditError) {
    console.error("renewal approved but audit entry failed:", auditError);
    warning = "The renewal was saved, but its audit entry could not be written. Tell an administrator: without it this renewal is not on record.";
  }

  // The member's in-app notice ("Credential renewed … new expiration date") is
  // raised by the database when the expiration date moves forward
  // (trg_notify_certification_issued, migration 048), so it is not inserted
  // again here. The email is sent here; sendEmail never throws and is a no-op
  // when email is not configured.
  const { data: member } = await admin.from("profiles").select("first_name,email").eq("id", memberId).maybeSingle();
  const to = (member as { email?: string | null } | null)?.email;
  if (to) {
    const firstName = (member as { first_name?: string | null } | null)?.first_name;
    const credential = escapeHtml(cert.cert_type ?? "ABCAC");
    const portalUrl = `${(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "")}/account/certifications`;
    await sendEmail({
      to,
      subject: `Your ${cert.cert_type ?? "ABCAC"} certification has been renewed`,
      html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#13233b"><h2 style="color:#861f24">Your certification has been renewed</h2><p>${firstName ? `Hi ${escapeHtml(firstName)},` : "Hi,"}</p><p>ABCAC approved the renewal of your <strong>${credential}</strong> certification${cert.cert_number ? ` (number ${escapeHtml(cert.cert_number)})` : ""}.</p><p><strong>New expiration date:</strong> ${escapeHtml(formatBusinessDate(decision.newExpiration))}</p><p><a href="${portalUrl}" style="display:inline-block;background:#861f24;color:white;text-decoration:none;padding:12px 18px;border-radius:8px">View your certification</a></p><p style="font-size:13px;color:#667085">Questions? Contact ${escapeHtml(siteConfig.contact.email)} or ${escapeHtml(siteConfig.contact.phone)}.</p><p style="font-size:13px;color:#667085">${escapeHtml(siteConfig.name)}</p></div>`,
    });
  }

  revalidatePath("/admin/renewals");
  revalidatePath(`/admin/members/${memberId}`);
  revalidatePath("/admin/applications");
  revalidatePath("/account/certifications");
  revalidatePath("/account/renewals");
  return { ok: true, previousExpiration: decision.previousExpiration, newExpiration: decision.newExpiration, ...(warning ? { warning } : {}) };
}

function escapeHtml(value: string) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string));
}
