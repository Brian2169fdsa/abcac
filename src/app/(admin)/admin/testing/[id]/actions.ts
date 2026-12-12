"use server";

// Admin → Exam queue → one registration: ABCAC's side of that registration's
// message thread (migration 076, `public.application_messages`).
//
// This is the `testing_request` branch of the same thread the applications
// console uses. Everything said in the sibling file
// src/app/(admin)/admin/applications/[id]/actions.ts about exports, whose
// rights the write runs with, and limited staff applies here unchanged; the
// only difference is which subject column the message is filed against, and
// that is chosen here rather than anywhere a caller can reach.

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { resolveCaller } from "@/lib/change-requests-server";
import { postThreadMessage } from "@/lib/application-threads-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type ActionResult = { ok: true } | { ok: false; error: string };

/**
 * Post ABCAC's turn on one exam registration's thread.
 *
 * `testingRequestId` is bound onto the action by the page (`.bind(null, id)`),
 * so the client cannot swap the record it is answering about.
 */
export async function postAdminTestingMessage(
  testingRequestId: string,
  body: string,
): Promise<ActionResult> {
  if (!testingRequestId) {
    return { ok: false, error: "Something went wrong. Reload the page and try again." };
  }

  const supabase = createSupabaseServerClient();
  const caller = await resolveCaller(supabase);
  if (!caller) return { ok: false, error: "Your session has expired. Sign in again." };
  if (!isAdminRole(caller.role)) {
    return { ok: false, error: "Only an administrator can reply on an exam registration thread." };
  }

  const posted = await postThreadMessage(supabase, {
    subject: { kind: "testing_request", id: testingRequestId },
    authorId: caller.userId,
    authorRole: "admin",
    authorName: caller.name || caller.email || null,
    body,
  });
  if (!posted.ok) return { ok: false, error: posted.error };

  revalidatePath(`/admin/testing/${testingRequestId}`);
  revalidatePath("/account/testing");
  return { ok: true };
}
