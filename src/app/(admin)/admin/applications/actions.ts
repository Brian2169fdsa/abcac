"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";

// Application-queue actions for staff. Replaces the browser-side update in
// components/admin/app-status-control.tsx (rendered on /admin/applications,
// /admin/applications/[id] and the member page).
//
// Same shape as members/[id]/billing-actions.ts: the caller's portal_role is
// RE-READ server-side from the cookie session and gated with isAdminRole, the
// write goes through the service-role client, and the audit row is written
// here with the real old → new transition.

type ActionResult = { ok: true } | { ok: false; error: string; message?: string };

/** Statuses staff can set. `draft` is the member's own unsubmitted state. */
const STAFF_STATUSES = ["submitted", "under_review", "approved", "rejected"];

/**
 * Set an application's review status. ADMIN-GATED.
 *
 * Refuses a `draft` (the member has not submitted it). The write is a
 * compare-and-set on the status that was read, so two staff deciding at once
 * cannot silently overwrite each other. The member is told by the database:
 * the migration-005 trigger emails on a status change and
 * trg_notify_application_status (migration 048) raises the in-app notification.
 */
export async function setApplicationStatus(applicationId: string, status: string): Promise<ActionResult> {
  if (!applicationId || typeof applicationId !== "string") return { ok: false, error: "bad_request" };
  if (typeof status !== "string" || !STAFF_STATUSES.includes(status)) {
    return { ok: false, error: "bad_request", message: "That is not a status an application can be set to." };
  }

  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  const { data: current, error: readError } = await admin
    .from("applications")
    .select("id,member_id,status,app_type")
    .eq("id", applicationId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!current) return { ok: false, error: "not_found", message: "That application no longer exists." };
  const app = current as { member_id?: string | null; status?: string | null; app_type?: string | null };
  const previous = app.status ?? null;
  if (previous === "draft") {
    return {
      ok: false,
      error: "not_submitted",
      message: "This application is still a draft. The member has not submitted it.",
    };
  }
  if (previous === status) return { ok: true };

  const write = admin
    .from("applications")
    .update({ status, reviewed_at: new Date().toISOString() })
    .eq("id", applicationId);
  const { data: changed, error } = await (previous === null
    ? write.is("status", null)
    : write.eq("status", previous)
  ).select("id");
  if (error) return { ok: false, error: error.message };
  if (!changed || changed.length === 0) {
    return {
      ok: false,
      error: "application_changed",
      message: "This application changed while you were working. Reload the page and try again.",
    };
  }

  try {
    await admin.from("admin_audit_log").insert({
      admin_id: user.id,
      action: "application_status",
      target_table: "applications",
      target_id: applicationId,
      details: { member_id: app.member_id ?? null, app_type: app.app_type ?? null, previous_status: previous, status },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath("/admin/applications");
  revalidatePath(`/admin/applications/${applicationId}`);
  if (app.member_id) revalidatePath(`/admin/members/${app.member_id}`);
  return { ok: true };
}
