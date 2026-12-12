"use server";

/**
 * The member's side of an EXAM REGISTRATION thread.
 *
 * This is the sibling of `account/applications/[id]/actions.ts`, and it is a
 * separate file on purpose rather than one action with a `kind` argument: the
 * subject arrives from a URL segment, and the only thing standing between a
 * guessed id and the wrong record is that this file can name exactly one
 * subject kind. An action that took the kind from its caller would move that
 * decision into the client bundle.
 *
 * `author_role` is hard-coded to "member" and never read from the form, and the
 * client is the COOKIE-SCOPED one: migration 076's INSERT policy is what
 * decides whether this member may post onto this exam registration, by testing
 * ownership through the parent record. `createSupabaseAdminClient` would bypass
 * that and let a guessed id reach another member's thread.
 */

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/current-user";
import { logAndMask } from "@/lib/member-safe-error";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { postThreadMessage } from "@/lib/application-threads-server";
import type { ThreadSubject } from "@/lib/application-threads";

export type PostMemberTestingMessageResult = { ok: true } | { ok: false; error: string };

export async function postMemberTestingMessage(
  testingRequestId: string,
  body: string,
): Promise<PostMemberTestingMessageResult> {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const subject: ThreadSubject = { kind: "testing_request", id: testingRequestId };

  // The byline, so the administrator reads a person rather than a uuid.
  //
  // Its error is BOUND and logged, but neither shown nor fatal: a failed
  // profile read costs the name only, 076 allows a null `author_name`, and
  // refusing to post someone's question because we could not look up their own
  // name would be the worse failure by a distance. `logAndMask`'s return value
  // is deliberately discarded — from the member's side nothing went wrong.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("first_name,last_name")
    .eq("id", memberId)
    .maybeSingle();
  if (profileError) logAndMask("account/testing/[id]:byline", profileError);
  const authorName = profileError
    ? null
    : [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim() || null;

  const result = await postThreadMessage(supabase, {
    subject,
    authorId: memberId,
    authorRole: "member",
    authorName,
    body,
  });

  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath(`/account/testing/${testingRequestId}`);
  revalidatePath("/account/testing");
  return { ok: true };
}
