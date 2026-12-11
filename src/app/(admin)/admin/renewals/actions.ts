"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { sendEmail } from "@/lib/email";
import { renewalApprovedEmail } from "@/lib/email-templates";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBusinessDate } from "@/lib/admin-reports";
import type { CertSchedule } from "@/lib/schedules";
import {
  decideRenewal,
  priorApprovalsFromAudit,
  renewalApplicationToClose,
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

  // The member's open renewal application this approval settles (if exactly
  // one can be identified — see renewalApplicationToClose).
  const settles = renewalApplicationToClose({
    cert,
    applications: (applicationsRes.data ?? []) as RenewalApplicationRow[],
    feeApplicationId: decision.fee?.applicationId ?? null,
  });

  // Compare-and-set on the expiration date that was read: two staff clicking at
  // once (or a double click) cannot both extend the credential. An expired
  // credential becomes active again. When the fee was paid on a renewal
  // application, the credential points at that application, which marks it as
  // fulfilled (migration 049) so it stops showing as "needs a certificate".
  // The same link is made to the open renewal application this approval
  // settles when the fee came another way (e.g. a separately created invoice):
  // without it the application, once approved below, would sit on the
  // Applications list as "approved, credential not yet renewed" for ever. The
  // application the credential pointed at before is kept in the audit entry.
  const patch: Record<string, unknown> = { expiration_date: decision.newExpiration };
  if (cert.status !== "active") patch.status = "active";
  const linkedApplicationId = decision.fee?.applicationId ?? settles.close?.id ?? null;
  if (linkedApplicationId) patch.source_application_id = linkedApplicationId;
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

  const warnings: string[] = [];

  // Close the member's open renewal application for this credential: the
  // renewal it asked for is done. Without this it kept reading "Submitted",
  // "Fee: Not recorded" and the pay-by-check notice on the member's
  // Application Status page after the credential had been renewed. Guarded on
  // the status that was read, so a decision a colleague just made is never
  // overwritten. The member is told by the database (migration 005 email,
  // trg_notify_application_status in-app notice). The renewal above is already
  // saved, so a failure here is a warning, not a failed approval.
  let closedApplicationId: string | null = null;
  const closedPreviousStatus = settles.close?.status ?? null;
  if (settles.close) {
    const write = admin
      .from("applications")
      .update({ status: "approved", reviewed_at: new Date().toISOString() })
      .eq("id", settles.close.id)
      .eq("member_id", memberId)
      .eq("app_type", "renewal");
    const { data: closed, error: closeError } = await (closedPreviousStatus === null
      ? write.is("status", null)
      : write.eq("status", closedPreviousStatus)
    ).select("id");
    if (closeError || !closed || (closed as unknown[]).length === 0) {
      if (closeError) console.error("renewal approved but the renewal application could not be closed:", closeError);
      warnings.push("The renewal was saved, but the member's renewal application could not be marked approved (it may have just been changed). Open it on the Applications page and set its status.");
    } else {
      closedApplicationId = settles.close.id;
    }
  }
  if (settles.leftOpen.length > 0) {
    warnings.push(
      settles.close || decision.fee?.applicationId
        ? `The member has ${settles.leftOpen.length === 1 ? "another open renewal application" : `${settles.leftOpen.length} other open renewal applications`} for ${cert.cert_type ?? "this credential"}. ${settles.leftOpen.length === 1 ? "It was" : "They were"} left as ${settles.leftOpen.length === 1 ? "it is" : "they are"} — decide ${settles.leftOpen.length === 1 ? "it" : "them"} on the Applications page.`
        : `The member has ${settles.leftOpen.length} open renewal applications for ${cert.cert_type ?? "this credential"}, so none was closed automatically. Decide them on the Applications page.`,
    );
  }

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
      renewal_application_id: linkedApplicationId,
      closed_application_id: closedApplicationId,
      closed_application_previous_status: closedApplicationId ? closedPreviousStatus : null,
      open_renewal_applications_left: settles.leftOpen.map((a) => a.id),
      previous_source_application_id: cert.source_application_id ?? null,
      override_unpaid: decision.overrideUnpaid,
      override_reason: decision.overrideReason,
    },
  });
  if (auditError) {
    console.error("renewal approved but audit entry failed:", auditError);
    warnings.push("The renewal was saved, but its audit entry could not be written. Tell an administrator: without it this renewal is not on record.");
  }
  // The application's own history (Applications page) gets the same entry a
  // manual status change writes (applications/actions.ts). Best-effort.
  if (closedApplicationId) {
    try {
      await admin.from("admin_audit_log").insert({
        admin_id: user.id,
        action: "application_status",
        target_table: "applications",
        target_id: closedApplicationId,
        details: {
          member_id: memberId,
          app_type: "renewal",
          previous_status: closedPreviousStatus,
          status: "approved",
          via: RENEWAL_APPROVED_ACTION,
          certification_id: certificationId,
        },
      });
    } catch {
      /* best-effort */
    }
  }
  const warning = warnings.length > 0 ? warnings.join(" ") : undefined;

  // The member's in-app notice ("Credential renewed … new expiration date") is
  // raised by the database when the expiration date moves forward
  // (trg_notify_certification_issued, migration 048), so it is not inserted
  // again here. The email is sent here; sendEmail never throws and is a no-op
  // when email is not configured.
  const { data: member } = await admin.from("profiles").select("first_name,email").eq("id", memberId).maybeSingle();
  const to = (member as { email?: string | null } | null)?.email;
  if (to) {
    await sendEmail({
      to,
      ...renewalApprovedEmail({
        firstName: (member as { first_name?: string | null } | null)?.first_name,
        credential: cert.cert_type,
        certNumber: cert.cert_number,
        newExpiration: formatBusinessDate(decision.newExpiration),
      }),
    });
  }

  revalidatePath("/admin/renewals");
  revalidatePath(`/admin/members/${memberId}`);
  revalidatePath("/admin/applications");
  if (closedApplicationId) revalidatePath(`/admin/applications/${closedApplicationId}`);
  revalidatePath("/account/applications");
  revalidatePath("/account/certifications");
  revalidatePath("/account/renewals");
  return { ok: true, previousExpiration: decision.previousExpiration, newExpiration: decision.newExpiration, ...(warning ? { warning } : {}) };
}
