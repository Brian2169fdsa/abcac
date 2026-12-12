"use server";

import { revalidatePath } from "next/cache";
import { pushTaskToClickUp } from "@/lib/clickup";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { describeError, logAndMask } from "@/lib/member-safe-error";
import { buildCertSyncPlan, type CertSyncPlan } from "@/lib/cert-sync";
import {
  CERT_SYNC_CERTIFICATIONS_UNAVAILABLE,
  CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN,
  CERT_SYNC_REQUEST_NOT_FOUND,
  CERT_SYNC_REQUEST_UNAVAILABLE,
  CERT_SYNC_SELECT_TWO,
} from "@/lib/cert-sync-refusal-copy";

// Every refusal below names a cause this action established. The two reads
// each bind their own `error`, because supabase-js RESOLVES a failed query
// (`{ data: null, error }`, nothing thrown) and a failed select yields
// `data: null`, not `[]` — so `certs ?? []` used to answer a database outage
// with "select at least two", to a member who had just selected three. The
// reasoning and the copy are in src/lib/cert-sync-refusal-copy.ts.

export type CertificationSyncInput = {
  id?: string | null;
  status: "draft" | "submitted";
  submissionMode: "digital" | "paper";
  fullName: string;
  phone: string;
  /** Ids of the member's OWN active `certifications` rows to synchronize. The
   *  server re-fetches these and computes the plan itself — nothing about the
   *  credential type/number/date, the target date, or the fee is trusted from
   *  the client. */
  certificationIds: string[];
  signatureName: string;
  paperDocumentPath?: string | null;
  paperFileName?: string | null;
};

export type CertificationSyncResult =
  | {
      ok: true;
      id: string;
      status: "draft" | "submitted";
      plan: CertSyncPlan | null;
      /**
       * Set when the save landed but a part of it did not run — today only the
       * draft whose `certifications` read failed, which is stored without its
       * plan. It is the member-facing sentence for that, and the form prints it
       * INSTEAD of the unqualified "Draft saved. You can safely leave and
       * return later." `plan: null` cannot stand in for it: a draft with
       * nothing ticked has a null plan and saved perfectly well.
       */
      incomplete?: string;
    }
  /**
   * `unavailable` marks the failures that are ABCAC's, not the member's: a read
   * or write that did not happen. The member has no next action for one of
   * these beyond trying again, so the form renders it as a fault rather than as
   * something to go and correct (see ./certification-sync-form.tsx). Absent
   * means a genuine refusal, where the sentence names what to do.
   */
  | { ok: false; error: string; unavailable?: true };

function clean(value: string, max = 200) {
  return value.trim().slice(0, max);
}

export async function saveCertificationSync(input: CertificationSyncInput): Promise<CertificationSyncResult> {
  const memberId = await requireUserId();
  const admin = createSupabaseAdminClient();
  const submissionMode = input.submissionMode === "paper" ? "paper" : "digital";
  const fullName = clean(input.fullName);
  const signatureName = clean(input.signatureName);
  const certificationIds = Array.from(new Set((input.certificationIds ?? []).slice(0, 6).map((id) => clean(id, 60))));

  let plan: CertSyncPlan | null = null;
  /** Set only when the read itself failed — never derived from empty data. */
  let certificationsUnavailable: string | null = null;
  if (submissionMode === "digital" && certificationIds.length > 0) {
    // Authoritative: read the member's OWN certifications fresh from the
    // database and compute the plan server-side — the client never supplies
    // a credential type, number, expiration date, month count, or fee.
    const { data: certs, error: certsError } = await admin
      .from("certifications")
      .select("id,cert_type,cert_number,expiration_date,status")
      .eq("member_id", memberId)
      .in("id", certificationIds);
    if (certsError || !certs) {
      // Deliberately NOT `certs ?? []`: an unreadable table is not an empty
      // selection, and buildCertSyncPlan cannot tell the two apart. Logged
      // here, at the failure, so that a draft save — which is not refused —
      // still leaves staff the real Postgres detail.
      certificationsUnavailable = logAndMask(
        "account/certification-sync:certifications-read",
        certsError ?? "certifications read returned neither data nor an error",
        CERT_SYNC_CERTIFICATIONS_UNAVAILABLE,
      );
    } else {
      const result = buildCertSyncPlan(certs);
      if (result.ok) plan = result.plan;
      else if (input.status === "submitted") return { ok: false, error: result.error };
    }
  }

  if (input.status === "submitted") {
    if (!fullName) return { ok: false, error: "Enter your full legal name." };
    if (submissionMode === "digital") {
      // Ahead of the selection check, which is the sentence this one replaces:
      // a read that did not happen is not evidence about the selection.
      if (certificationsUnavailable) return { ok: false, error: certificationsUnavailable, unavailable: true };
      if (!plan) return { ok: false, error: CERT_SYNC_SELECT_TWO };
      if (!signatureName) return { ok: false, error: "Type your full name to sign the request." };
    }
    if (submissionMode === "paper" && !input.paperDocumentPath) return { ok: false, error: "Upload your completed paper form." };
  }

  const details = {
    version: 2,
    requestKind: "certification_sync",
    submissionMode,
    fullName,
    phone: clean(input.phone, 40),
    plan,
    /**
     * The member's own ticks, stored whether or not a plan could be computed.
     * `plan.items` used to be the only record of them, so a draft saved while
     * the certifications read was failing came back with every box clear — the
     * work the member had just been told they could safely leave. Nothing is
     * trusted from these: they pre-tick the checkboxes on reload, and every
     * credential type, date, month count and fee is recomputed from the
     * database on the next save.
     */
    selectedCertificationIds: certificationIds,
    paperDocumentPath: input.paperDocumentPath || null,
    paperFileName: input.paperFileName || null,
  };

  let previousStatus: string | null = null;
  if (input.id) {
    const { data: existing, error: existingError } = await admin.from("applications").select("id,status").eq("id", input.id).eq("member_id", memberId).eq("app_type", "cert_sync").maybeSingle();
    // A lookup that failed is not a row that is missing. maybeSingle() reports
    // a genuine no-match as `{ data: null, error: null }`, so the two are
    // separable here — `!existing` on its own cannot tell them apart, and it
    // used to answer a database outage with "request not found".
    if (existingError) {
      return {
        ok: false,
        error: logAndMask("account/certification-sync:request-lookup", existingError, CERT_SYNC_REQUEST_UNAVAILABLE),
        unavailable: true,
      };
    }
    if (!existing) return { ok: false, error: CERT_SYNC_REQUEST_NOT_FOUND };
    previousStatus = existing.status ?? null;
    if (!["draft", "submitted"].includes(previousStatus ?? "")) return { ok: false, error: "This request is already being reviewed." };
  }

  const credentialLabel = plan?.items.map((item) => item.certType).filter(Boolean).join(", ") || "Multiple credentials";
  const row = {
    member_id: memberId,
    app_type: "cert_sync",
    cert_type: credentialLabel,
    status: input.status,
    submitted_at: input.status === "submitted" ? new Date().toISOString() : null,
    member_notes: JSON.stringify(details),
    attested: input.status === "submitted" && submissionMode === "digital",
    attested_at: input.status === "submitted" && submissionMode === "digital" ? new Date().toISOString() : null,
    signature_name: submissionMode === "digital" ? signatureName || null : null,
  };

  const query = input.id
    ? admin.from("applications").update(row).eq("id", input.id).eq("member_id", memberId).select("id").single()
    : admin.from("applications").insert(row).select("id").single();
  const { data, error } = await query;
  // `error.message` here is raw Postgres — a check-constraint name or an RLS
  // refusal — and the form prints whatever comes back straight at the member.
  if (error || !data?.id) {
    return {
      ok: false,
      error: logAndMask("account/certification-sync:save", error ?? "no row returned"),
      unavailable: true,
    };
  }

  if (input.status === "submitted" && previousStatus !== "submitted") {
    const summary = plan
      ? `${plan.items.length} credential(s) synchronizing to ${plan.targetExpiration}; ${plan.totalMonths} month(s) total; expected payment $${(plan.totalFeeCents / 100).toFixed(2)}; ${submissionMode} submission.`
      : `${submissionMode} submission.`;
    const { error: taskError } = await admin.from("member_tasks").insert({
      member_id: memberId,
      title: "Review certification sync request",
      detail: `Application ${data.id}. ${summary}`,
      priority: "high",
      status: "open",
      visible_to_member: false,
    });
    if (taskError) {
      // supabase-js RESOLVES a failed insert too, so this error was being
      // discarded and the miss left no trace anywhere at all.
      //
      // Nothing is refused and nothing is said to the member, deliberately.
      // The thing they asked for DID happen: the `applications` row above is
      // written and `status: "submitted"`, and /admin/applications lists every
      // non-draft row of that table, so this submission is in the queue staff
      // decide from whether or not this insert landed. Telling them it failed
      // would be false, and the form keeps no id for a refused submit, so they
      // would file a second $15-a-month request — the same duplicate ./page.tsx
      // already warns about. What is genuinely lost is the high-priority work
      // item on the staff task rail, which is ABCAC's to notice, not the
      // member's to chase: hence the application id in the line below, so the
      // request can be found and the task re-created by hand.
      console.error(
        `[account/certification-sync:review-task] application ${data.id} is submitted and listed in`
        + ` /admin/applications, but its staff review task was not created:`
        + ` ${describeError(taskError)}`,
      );
    }
    void pushTaskToClickUp({
      title: "Review certification sync request",
      detail: summary,
      priority: "high",
      adminUrl: `${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/admin/applications`,
    });
  }

  revalidatePath("/account/certification-sync");
  revalidatePath("/account/applications");
  revalidatePath("/admin/applications");
  // A submitted request never reaches here with an unreadable certifications
  // table — it is refused above — so this is the draft path, which #235 left
  // un-refused on purpose and which therefore has to say so itself.
  const incomplete =
    certificationsUnavailable && input.status !== "submitted"
      ? CERT_SYNC_DRAFT_SAVED_WITHOUT_PLAN
      : undefined;
  return { ok: true, id: data.id, status: input.status, plan, incomplete };
}
