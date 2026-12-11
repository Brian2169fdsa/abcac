"use server";

// Member deletes one of their own, not-yet-reviewed CEU records.
//
// Same reason as documents/actions.ts: members can upload to and read from the
// private `ceu-certificates` bucket but have no DELETE policy on it, so the
// certificate file used to stay behind after the record was deleted. The row is
// deleted through the member's own client (RLS + the guard_ceu_delete trigger
// from migration 053 still apply: pending records only); the file is then
// removed with the service role, limited to the member's own folder.

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";

export type DeleteResult = { ok: true } | { ok: false; error: string };

const BUCKET = "ceu-certificates";

export async function deleteOwnCeuRecord(recordId: string): Promise<DeleteResult> {
  const memberId = await requireUserId();
  const id = String(recordId ?? "").trim();
  if (!id) return { ok: false, error: "CEU record not found." };

  const supabase = createSupabaseServerClient();
  const { data: record, error: readError } = await supabase
    .from("ceu_records")
    .select("id,certificate_url,status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: "Could not load this CEU record. Please try again." };
  if (!record) return { ok: false, error: "CEU record not found." };
  if ((record.status ?? "pending") !== "pending") {
    return { ok: false, error: "ABCAC has already reviewed this CEU record, so it can no longer be deleted." };
  }

  const { data: deleted, error: deleteError } = await supabase
    .from("ceu_records")
    .delete()
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (deleteError) return { ok: false, error: deleteError.message || "Could not delete this CEU record." };
  if (!Array.isArray(deleted) || deleted.length === 0) {
    return { ok: false, error: "This CEU record could not be deleted. It may already have been reviewed." };
  }

  const filePath: string | null =
    typeof record.certificate_url === "string" && record.certificate_url ? record.certificate_url : null;
  if (filePath && filePath.startsWith(`${memberId}/`) && !filePath.includes("..")) {
    try {
      const { error: removeError } = await createSupabaseAdminClient().storage.from(BUCKET).remove([filePath]);
      if (removeError) console.error("CEU certificate removal failed:", removeError.message);
    } catch (error) {
      console.error("CEU certificate removal failed:", error instanceof Error ? error.message : error);
    }
  }

  revalidatePath("/account/ceus");
  return { ok: true };
}
