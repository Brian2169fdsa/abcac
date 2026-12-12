"use server";

/**
 * The member's side of an application thread.
 *
 * `author_role` is hard-coded to "member" here and nowhere taken from the form.
 * This file is reachable only from the member portal, so there is no case in
 * which it should write ABCAC's answer — and migration 076's INSERT policy
 * refuses `'admin'` from a non-staff session anyway. Two gates, deliberately.
 *
 * The COOKIE-SCOPED client, not the admin one: 076's RLS is what decides
 * whether this member may post onto this application, by testing ownership
 * through the parent record. `createSupabaseAdminClient` would bypass that and
 * let a guessed id reach another member's thread.
 */

import { revalidatePath } from "next/cache";
import { requireUserId } from "@/lib/auth/current-user";
import { logAndMask } from "@/lib/member-safe-error";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { postThreadMessage } from "@/lib/application-threads-server";
import type { ThreadSubject } from "@/lib/application-threads";

export type PostMemberMessageResult = { ok: true } | { ok: false; error: string };

export async function postMemberApplicationMessage(
  applicationId: string,
  body: string,
): Promise<PostMemberMessageResult> {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const subject: ThreadSubject = { kind: "application", id: applicationId };

  // The byline, so the administrator reads a person rather than a uuid.
  //
  // Its error is BOUND and logged, but not shown and not fatal: a failed
  // profile read costs the name only, 076 allows a null author_name, and
  // refusing to post someone's question because we could not look up their own
  // name would be the worse failure by a distance. `logAndMask`'s return value
  // is deliberately discarded — there is no member-facing sentence here,
  // because from the member's side nothing went wrong.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("first_name,last_name")
    .eq("id", memberId)
    .maybeSingle();
  if (profileError) logAndMask("account/applications/[id]:byline", profileError);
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

  revalidatePath(`/account/applications/${applicationId}`);
  revalidatePath("/account/applications");
  return { ok: true };
}
