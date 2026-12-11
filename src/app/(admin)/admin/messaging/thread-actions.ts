"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { isUuid, requireStaffCaller, staffFailure, writeStaffAudit, type StaffActionFailure } from "@/lib/auth/staff-action";

// Staff side of the message threads on /admin/messaging
// (components/admin/admin-messaging.tsx): reply in a member's thread and mark a
// member's messages read. ADMIN-GATED; replaces the browser-side INSERT /
// UPDATE on `messages` and the client-side audit insert.
//
// A staff reply is a `messages` row with sender_role = 'admin' (migration 014).
// The member's in-app notification is raised by the `trg_notify_message` DB
// trigger (migration 034) on that insert, as before — nothing is sent here.

/** A `messages` row as the thread list renders it. */
export type ThreadMessage = {
  id: string;
  member_id: string;
  from_name: string | null;
  subject: string | null;
  body: string | null;
  is_read: boolean | null;
  created_at: string | null;
  sender_role: string | null;
};

// Same caps as sendMemberMessage (members/[id]/cockpit-actions.ts).
const MAX_SUBJECT = 200;
const MAX_BODY = 10000;

/** The page shows at most 1,000 messages, so no thread can ask for more. */
const MAX_IDS = 1000;
const ID_CHUNK = 100;

function revalidateThreads(memberId: string) {
  revalidatePath("/admin/messaging");
  revalidatePath(`/admin/members/${memberId}`);
}

/** Send a staff reply in a member's thread. Returns the stored message. */
export async function replyToMemberThread(
  memberId: string,
  subject: string,
  body?: string | null,
): Promise<{ ok: true; message: ThreadMessage } | StaffActionFailure> {
  if (!isUuid(memberId)) return staffFailure("bad_request");
  if (typeof subject !== "string" || (body != null && typeof body !== "string")) return staffFailure("bad_request");
  const trimmedSubject = subject.trim();
  const trimmedBody = (body ?? "").trim();
  if (!trimmedSubject) return staffFailure("subject_required", "Enter a subject.");
  if (trimmedSubject.length > MAX_SUBJECT) {
    return staffFailure("too_long", `Keep the subject under ${MAX_SUBJECT} characters.`);
  }
  if (trimmedBody.length > MAX_BODY) {
    return staffFailure("too_long", `Keep the message under ${MAX_BODY.toLocaleString("en-US")} characters.`);
  }

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;

  const admin = createSupabaseAdminClient();
  const { data: member, error: memberError } = await admin
    .from("profiles")
    .select("id")
    .eq("id", memberId)
    .maybeSingle();
  if (memberError) return staffFailure("load_failed", `Could not load the member: ${memberError.message}`);
  if (!member) return staffFailure("not_found", "That member no longer exists.");

  const { data: created, error } = await admin
    .from("messages")
    .insert({
      member_id: memberId,
      from_name: "ABCAC Admin",
      subject: trimmedSubject,
      body: trimmedBody || null,
      sender_role: "admin",
      is_read: false,
    })
    .select("id,member_id,from_name,subject,body,is_read,created_at,sender_role")
    .single();
  if (error || !created) {
    return staffFailure("send_failed", `Could not send the reply${error?.message ? `: ${error.message}` : "."}`);
  }
  const message = created as ThreadMessage;

  await writeStaffAudit(admin, {
    adminId: caller.userId,
    action: "message_sent",
    targetTable: "messages",
    targetId: message.id ?? null,
    details: { member_id: memberId, subject: trimmedSubject, reply: true },
  });

  revalidateThreads(memberId);
  revalidatePath("/account/messages");
  revalidatePath("/account");
  return { ok: true, message };
}

/**
 * Mark the member-written messages staff just opened as read. Only the ids the
 * thread was showing are touched (a message that arrives meanwhile stays
 * unread), and only rows that really are this member's own unread messages —
 * a staff message's `is_read` belongs to the member and is never changed here.
 * Returns the ids that were marked. Not audited: nothing is decided.
 */
export async function markThreadRead(
  memberId: string,
  messageIds: string[],
): Promise<{ ok: true; ids: string[] } | StaffActionFailure> {
  if (!isUuid(memberId)) return staffFailure("bad_request");
  if (!Array.isArray(messageIds) || messageIds.length > MAX_IDS || !messageIds.every(isUuid)) {
    return staffFailure("bad_request");
  }
  const ids = Array.from(new Set(messageIds));

  const caller = await requireStaffCaller();
  if (!caller.ok) return caller;
  if (ids.length === 0) return { ok: true, ids: [] };

  const admin = createSupabaseAdminClient();
  const marked: string[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await admin
      .from("messages")
      .update({ is_read: true })
      .eq("member_id", memberId)
      .eq("sender_role", "member")
      .eq("is_read", false)
      .in("id", ids.slice(i, i + ID_CHUNK))
      .select("id");
    if (error) return staffFailure("update_failed", `Could not mark the thread as read: ${error.message}`);
    for (const row of (data as { id: string }[] | null) ?? []) marked.push(row.id);
  }

  if (marked.length > 0) revalidateThreads(memberId);
  return { ok: true, ids: marked };
}
