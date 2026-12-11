"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { recordOfflinePayment, type OfflinePaymentInput } from "@/lib/offline-payments";

// Staff-only "Record offline payment" (check / money order / cash). Same shape
// as members/[id]/billing-actions.ts: re-read the caller from the cookie
// session → isAdminRole gate → service-role write → admin_audit_log →
// revalidatePath. No Stripe is ever called. All validation and the state
// transition live in src/lib/offline-payments.ts.

export type RecordOfflinePaymentResult =
  | { ok: true; paymentId: string | null; duplicate: boolean; warning?: string }
  | { ok: false; error: string };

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

export async function recordOfflinePaymentAction(input: OfflinePaymentInput): Promise<RecordOfflinePaymentResult> {
  const caller = await requireCaller();
  if (!caller.ok) return caller;
  if (!isAdminRole(caller.role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const result = await recordOfflinePayment(admin, input, caller.userId);
  if (!result.ok) return result;

  const p = result.input;
  // A repeat submit changed nothing new — the first one already wrote the audit entry.
  if (!result.duplicate) {
    try {
      await admin.from("admin_audit_log").insert({
        admin_id: caller.userId,
        action: "offline_payment_recorded",
        target_table: result.targetTable,
        target_id: p.targetId,
        details: {
          member_id: p.memberId,
          payment_id: result.paymentId,
          amount_cents: p.amountCents,
          method: p.method,
          reference: p.reference,
          received_on: p.receivedOn,
          note: p.note,
        },
      });
    } catch {
      /* best-effort */
    }
  }

  revalidatePath("/admin/finance");
  revalidatePath(`/admin/members/${p.memberId}`);
  if (p.targetType === "testing_request") {
    revalidatePath("/admin/testing");
    revalidatePath(`/admin/testing/${p.targetId}`);
    revalidatePath("/account/testing");
  } else if (p.targetType === "invoice") {
    revalidatePath("/admin/invoices");
    revalidatePath("/account/invoices");
  } else if (p.targetType === "application") {
    revalidatePath("/admin/applications");
    revalidatePath(`/admin/applications/${p.targetId}`);
    revalidatePath("/account/applications");
  } else {
    revalidatePath("/admin/requests");
    revalidatePath("/account/requests");
  }
  return {
    ok: true,
    paymentId: result.paymentId,
    duplicate: result.duplicate,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}
