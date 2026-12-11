"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAdminRole } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type Result = { ok: true } | { ok: false; error: string };

const MIGRATION_HINT =
  "The inbox cannot record this yet: the handled columns are missing from the database. Apply migration 061 (contact inbox) and try again.";

/** PostgREST / Postgres "no such column" for the columns migration 061 adds. */
function isMissingHandledColumn(error: { code?: string | null; message?: string | null }): boolean {
  if (error.code === "PGRST204" || error.code === "42703") return true;
  return /handled_(at|by)/i.test(error.message ?? "");
}

/**
 * Mark a contact-form submission handled (or reopen it). Staff only. Runs on
 * the cookie-bound client, so the write is also subject to the staff UPDATE
 * policy migration 061 adds to contact_messages.
 */
export async function setContactMessageHandled(id: string, handled: boolean): Promise<Result> {
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "Not authorized." };
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return { ok: false, error: "Not authorized." };
  if (!id || typeof id !== "string") return { ok: false, error: "Invalid message." };

  const patch = handled
    ? { handled_at: new Date().toISOString(), handled_by: user.id }
    : { handled_at: null, handled_by: null };
  const { data, error } = await sb.from("contact_messages").update(patch).eq("id", id).select("id");
  if (error) {
    return { ok: false, error: isMissingHandledColumn(error) ? MIGRATION_HINT : error.message ?? "Update failed." };
  }
  // No row back: the id is unknown, or the staff UPDATE policy is not in place.
  if (!Array.isArray(data) || data.length === 0) {
    return { ok: false, error: "That message could not be updated. It may have been removed, or migration 061 (contact inbox) has not been applied." };
  }

  // Best-effort audit entry (supabase-js reports errors, it does not throw).
  const audit = await sb.from("admin_audit_log").insert({
    admin_id: user.id,
    action: handled ? "contact_message_handled" : "contact_message_reopened",
    target_table: "contact_messages",
    target_id: id,
    details: null,
  });
  if (audit?.error) console.error("contact inbox audit entry failed:", audit.error);

  revalidatePath("/admin/inbox");
  return { ok: true };
}

/** <form action> wrapper: reports a failure back to the page as ?error=. */
export async function contactHandledFormAction(formData: FormData): Promise<void> {
  const id = String(formData.get("id") ?? "");
  const handled = formData.get("handled") === "1";
  const result = await setContactMessageHandled(id, handled);
  if (!result.ok) redirect(`/admin/inbox?error=${encodeURIComponent(result.error)}`);
  redirect("/admin/inbox");
}
