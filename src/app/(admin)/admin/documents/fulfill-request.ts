"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { FULFILLED_STATUS, OPEN_STATUS } from "@/lib/document-fulfillment";
import { isUuid, requireStaffCaller, staffFailure, writeStaffAudit, type StaffActionFailure } from "@/lib/auth/staff-action";

// Mark an open document request fulfilled (the "Fulfill" button on the admin
// Documents page). ADMIN-GATED; replaces the browser-side UPDATE + client-side
// audit insert in components/admin/fulfill-request-button.tsx.
//
// document_requests.status is `open | fulfilled` (migration 010). Only an OPEN
// request can be fulfilled: one the member's own upload already closed
// (lib/document-fulfillment.ts), or that a colleague just fulfilled, is refused
// instead of having its fulfilled_at overwritten.

type FulfillResult = { ok: true } | StaffActionFailure;

const STALE = "This request was already fulfilled. The list has been refreshed.";

export async function fulfillDocumentRequest(id: string): Promise<FulfillResult> {
  if (!isUuid(id)) return staffFailure("bad_request");

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;

  const admin = createSupabaseAdminClient();
  const { data: current, error: loadError } = await admin
    .from("document_requests")
    .select("id,member_id,document_type,status")
    .eq("id", id)
    .maybeSingle();
  if (loadError) return staffFailure("load_failed", `Could not load the request: ${loadError.message}`);
  if (!current) return staffFailure("not_found");
  if (current.status !== OPEN_STATUS) return staffFailure("already_decided", STALE);

  const { data: changed, error } = await admin
    .from("document_requests")
    .update({ status: FULFILLED_STATUS, fulfilled_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", OPEN_STATUS)
    .select("id");
  if (error) return staffFailure("update_failed", `Update failed: ${error.message}`);
  if (!changed || changed.length === 0) return staffFailure("already_decided", STALE);

  const memberId = (current.member_id as string | null) ?? null;
  await writeStaffAudit(admin, {
    adminId: caller.userId,
    action: "document_request_fulfilled",
    targetTable: "document_requests",
    targetId: id,
    details: { member_id: memberId, document_type: current.document_type ?? null },
  });

  revalidatePath("/admin/documents");
  if (memberId) revalidatePath(`/admin/members/${memberId}`);
  revalidatePath("/account/documents");
  revalidatePath("/account");
  return { ok: true };
}
