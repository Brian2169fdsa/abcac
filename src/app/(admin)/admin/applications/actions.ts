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

/** Longest note staff can send with a decision. */
const MAX_NOTE = 2000;

/**
 * Set an application's review status, optionally with a note for the member.
 * ADMIN-GATED.
 *
 * Refuses a `draft` (the member has not submitted it). The write is a
 * compare-and-set on the status that was read, so two staff deciding at once
 * cannot silently overwrite each other. The member is told by the database:
 * the migration-005 trigger emails on a status change and
 * trg_notify_application_status (migration 048) raises the in-app notification.
 *
 * `note` is the reviewer note the MEMBER sees (applications.admin_notes: it is
 * the body of that notification and is shown on their Application Status
 * page). It is saved in the same write as the status so the notification
 * carries it. Leave it out to keep the note already on the application; pass
 * an empty string to clear it. A rejection must have a note — either passed
 * here or already saved — because the member is told to read it.
 */
export async function setApplicationStatus(applicationId: string, status: string, note?: string | null): Promise<ActionResult> {
  if (!applicationId || typeof applicationId !== "string") return { ok: false, error: "bad_request" };
  if (typeof status !== "string" || !STAFF_STATUSES.includes(status)) {
    return { ok: false, error: "bad_request", message: "That is not a status an application can be set to." };
  }
  if (note != null && typeof note !== "string") return { ok: false, error: "bad_request" };
  const noteGiven = typeof note === "string";
  const cleanNote = noteGiven ? note.trim() : "";
  if (cleanNote.length > MAX_NOTE) {
    return { ok: false, error: "bad_request", message: `Keep the note under ${MAX_NOTE} characters.` };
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
    .select("id,member_id,status,app_type,admin_notes")
    .eq("id", applicationId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!current) return { ok: false, error: "not_found", message: "That application no longer exists." };
  const app = current as { member_id?: string | null; status?: string | null; app_type?: string | null; admin_notes?: string | null };
  const previous = app.status ?? null;
  if (previous === "draft") {
    return {
      ok: false,
      error: "not_submitted",
      message: "This application is still a draft. The member has not submitted it.",
    };
  }
  // Approving a Certification Sync here would only flip the status: no
  // expiration date moves and sync is not enabled. The apply action
  // (applyCertSync → applyCertSyncPlan) checks the payment, writes the dates
  // and approves in one step, so that is the only way to approve one.
  if (app.app_type === "cert_sync" && status === "approved" && previous !== "approved") {
    return {
      ok: false,
      error: "use_apply_sync",
      message:
        "A Certification Sync request is approved with Apply sync (the \"Apply synchronized dates\" button on the Applications list), which moves the expiration dates and approves the request together. Setting it to approved here would move no dates.",
    };
  }
  const savedNote = (app.admin_notes ?? "").trim();
  const noteChanges = noteGiven && cleanNote !== savedNote;
  if (status === "rejected" && previous !== "rejected" && !(noteGiven ? cleanNote : savedNote)) {
    return {
      ok: false,
      error: "note_required",
      message: "Add a note telling the member why the application was not approved. They are sent this note with the decision.",
    };
  }
  if (previous === status && !noteChanges) return { ok: true };

  const patch: Record<string, unknown> = { status, reviewed_at: new Date().toISOString() };
  if (noteGiven) patch.admin_notes = cleanNote || null;
  const write = admin
    .from("applications")
    .update(patch)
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
      details: {
        member_id: app.member_id ?? null,
        app_type: app.app_type ?? null,
        previous_status: previous,
        status,
        ...(noteGiven ? { note_to_member: cleanNote || null } : {}),
      },
    });
  } catch {
    /* best-effort */
  }

  revalidatePath("/admin/applications");
  revalidatePath(`/admin/applications/${applicationId}`);
  if (app.member_id) revalidatePath(`/admin/members/${app.member_id}`);
  revalidatePath("/account/applications");
  return { ok: true };
}
