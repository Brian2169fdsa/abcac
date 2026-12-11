"use server";

// Member deletes (or renames the type of) one of their own, not-yet-reviewed
// documents.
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
import { DRAFT_PACKET_DELETE_MESSAGE, LOCKED_PACKET_MESSAGE, packetLinkFor, type PacketApplication, type PacketLink } from "./packet-lock";

export type DeleteResult = { ok: true } | { ok: false; error: string };

const BUCKET = "member-documents";
const MAX_DOCUMENT_TYPE = 120;

/** The member's application (if any) whose packet this file belongs to. */
async function packetLinkForMember(
  supabase: ReturnType<typeof createSupabaseServerClient>,
  memberId: string,
  filePath: string,
): Promise<{ ok: true; link: PacketLink | null } | { ok: false }> {
  const { data, error } = await supabase.from("applications").select("id,status,member_notes").eq("member_id", memberId);
  if (error) return { ok: false };
  return { ok: true, link: packetLinkFor(filePath, (data ?? []) as PacketApplication[]) };
}

/**
 * Member renames the type of one of their own, not-yet-reviewed documents.
 *
 * A server action (the browser used to write the row directly) so the packet
 * rule is enforced here: a document that is part of a SUBMITTED application's
 * packet cannot be changed. The write still goes through the member's own
 * client, so RLS and guard_document_write (migration 053) apply as before.
 */
export async function updateOwnDocumentType(documentId: string, documentType: string): Promise<DeleteResult> {
  const memberId = await requireUserId();
  const id = String(documentId ?? "").trim();
  const type = typeof documentType === "string" ? documentType.trim() : "";
  if (!id) return { ok: false, error: "Document not found." };
  if (!type) return { ok: false, error: "Enter a document type." };
  if (type.length > MAX_DOCUMENT_TYPE) return { ok: false, error: `Keep the document type under ${MAX_DOCUMENT_TYPE} characters.` };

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
    return { ok: false, error: "ABCAC has already reviewed this document, so it can no longer be changed." };
  }
  if (typeof doc.file_path === "string" && doc.file_path) {
    const packet = await packetLinkForMember(supabase, memberId, doc.file_path);
    if (!packet.ok) return { ok: false, error: "Could not check this document. Please try again." };
    if (packet.link?.locked) return { ok: false, error: LOCKED_PACKET_MESSAGE };
  }

  const { data: changed, error: updateError } = await supabase
    .from("documents")
    .update({ document_type: type })
    .eq("id", id)
    .eq("member_id", memberId)
    .select("id");
  if (updateError) return { ok: false, error: updateError.message || "Could not save this document." };
  if (!Array.isArray(changed) || changed.length === 0) {
    return { ok: false, error: "This document could not be changed. It may already have been reviewed." };
  }
  revalidatePath("/account/documents");
  return { ok: true };
}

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
  // request) is also listed here. Once that application is submitted the
  // packet is locked with it (packet-lock.ts); while it is still a draft,
  // deleting the file would leave the draft pointing at nothing.
  if (filePath) {
    const packet = await packetLinkForMember(supabase, memberId, filePath);
    if (!packet.ok) return { ok: false, error: "Could not check this document. Please try again." };
    if (packet.link) {
      return { ok: false, error: packet.link.locked ? LOCKED_PACKET_MESSAGE : DRAFT_PACKET_DELETE_MESSAGE };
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
