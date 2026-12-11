"use server";

// Member deletes one of their own, not-yet-reviewed documents.
//
// Why a server action: members have INSERT and SELECT policies on the private
// `member-documents` bucket but no DELETE policy (migrations 001/002/018), so a
// browser-side `storage.remove()` is filtered out by RLS and reports success
// while the file stays in storage. The page said "deleted" and kept the file.
// Here the row is deleted through the member's own client — so RLS and the
// guard_document_delete trigger (migration 053: pending documents only) still
// decide whether it may go — and only then is the file removed with the
// service role, limited to the member's own folder.

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";

export type DeleteResult = { ok: true } | { ok: false; error: string };

const BUCKET = "member-documents";

export async function deleteOwnDocument(documentId: string): Promise<DeleteResult> {
  const memberId = await requireUserId();
  const id = String(documentId ?? "").trim();
  if (!id) return { ok: false, error: "Document not found." };

  const supabase = createSupabaseServerClient();
  const { data: doc, error: readError } = await supabase
    .from("documents")
    .select("id,file_path,status")
    .eq("id", id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (readError) return { ok: false, error: "Could not load this document. Please try again." };
  if (!doc) return { ok: false, error: "Document not found." };
  if ((doc.status ?? "pending") !== "pending") {
    return { ok: false, error: "ABCAC has already reviewed this document, so it can no longer be deleted." };
  }

  const filePath: string | null = typeof doc.file_path === "string" && doc.file_path ? doc.file_path : null;

  // A paper packet uploaded for an application (or a certification sync
  // request) is also listed here. Deleting it would leave that application
  // pointing at a file that no longer exists.
  if (filePath) {
    const { data: applications, error: applicationsError } = await supabase
      .from("applications")
      .select("id,member_notes")
      .eq("member_id", memberId);
    if (applicationsError) return { ok: false, error: "Could not check this document. Please try again." };
    const inUse = (applications ?? []).some(
      (application: { member_notes?: string | null }) =>
        typeof application.member_notes === "string" && application.member_notes.includes(filePath),
    );
    if (inUse) {
      return {
        ok: false,
        error: "This file is the paper packet for one of your applications, so it can't be deleted here. Message ABCAC if it needs to be replaced.",
      };
    }
  }

  const { data: deleted, error: deleteError } = await supabase
    .from("documents")
    .delete()
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (deleteError) return { ok: false, error: deleteError.message || "Could not delete this document." };
  if (!Array.isArray(deleted) || deleted.length === 0) {
    return { ok: false, error: "This document could not be deleted. It may already have been reviewed." };
  }

  // The record is gone; now remove the file. Only ever inside the member's own
  // folder, whatever path the row carried. Best effort: a storage hiccup must
  // not resurrect the record, so it is logged rather than reported as failure.
  if (filePath && filePath.startsWith(`${memberId}/`) && !filePath.includes("..")) {
    try {
      const { error: removeError } = await createSupabaseAdminClient().storage.from(BUCKET).remove([filePath]);
      if (removeError) console.error("document file removal failed:", removeError.message);
    } catch (error) {
      console.error("document file removal failed:", error instanceof Error ? error.message : error);
    }
  }

  revalidatePath("/account/documents");
  return { ok: true };
}
