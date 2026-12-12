"use server";

// Admin → Applications → one application: ABCAC's side of that application's
// message thread (migration 076, `public.application_messages`).
//
// ── EXPORTS ──────────────────────────────────────────────────────────────────
// This file carries "use server", so EVERY export must be an async function.
// An `export const` here type-checks, lints and passes the tests, then breaks
// `next build` with "A 'use server' file can only export async functions".
// Anything that is not an action stays module-private.
//
// ── WHOSE RIGHTS THE WRITE RUNS WITH ─────────────────────────────────────────
// The cookie-scoped client, NOT `createSupabaseAdminClient()`. The detail page
// reads with the service role because it has to assemble a packet across
// tables, but a WRITE here goes through the caller's own session so migration
// 076's INSERT policy (`is_admin()`) is a real second gate rather than one the
// server role bypasses. `author_role` is settled here from the session, never
// taken from the request.
//
// ── LIMITED STAFF MAY READ, NOT REPLY ────────────────────────────────────────
// `isAdminRole` is deliberately false for the limited-staff tier
// (src/lib/auth/roles.ts), and 076 grants INSERT to `is_admin()` only. So this
// gate and the database agree: staff see the thread, an administrator answers
// it. The page hides the composer for staff, but that is decoration — this is
// the boundary.

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { resolveCaller } from "@/lib/change-requests-server";
import { postThreadMessage } from "@/lib/application-threads-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type ActionResult = { ok: true } | { ok: false; error: string };

/**
 * Post ABCAC's turn on one application's thread.
 *
 * `applicationId` is bound onto the action by the page (`.bind(null, id)`), so
 * the client cannot swap the record it is answering about.
 */
export async function postAdminApplicationMessage(
  applicationId: string,
  body: string,
): Promise<ActionResult> {
  if (!applicationId) return { ok: false, error: "Something went wrong. Reload the page and try again." };

  const supabase = createSupabaseServerClient();
  const caller = await resolveCaller(supabase);
  if (!caller) return { ok: false, error: "Your session has expired. Sign in again." };
  if (!isAdminRole(caller.role)) {
    return { ok: false, error: "Only an administrator can reply on an application thread." };
  }

  const posted = await postThreadMessage(supabase, {
    subject: { kind: "application", id: applicationId },
    authorId: caller.userId,
    // Settled here, from the session's role — not read off the form.
    authorRole: "admin",
    authorName: caller.name || caller.email || null,
    body,
  });
  if (!posted.ok) return { ok: false, error: posted.error };

  revalidatePath(`/admin/applications/${applicationId}`);
  // The member's own view of the same thread.
  revalidatePath(`/account/applications/${applicationId}`);
  revalidatePath("/account/applications");
  return { ok: true };
}
