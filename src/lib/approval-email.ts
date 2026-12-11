// Plain server-side module — deliberately NOT a "use server" file. Every export
// of a "use server" file becomes a server action that any signed-in browser can
// invoke directly by id; this helper is only ever meant to be called from
// approveMemberAccount (src/app/(admin)/admin/members/actions.ts) as part of an
// approval, never on its own. It keeps its own admin gate as defence in depth.
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { deliverEmail } from "@/lib/email";
import { accountApprovedEmail } from "@/lib/email-templates";
import { isAdminRole } from "@/lib/auth/roles";

type SendResult = { ok: true } | { ok: false; error: string };

// ADMIN-GATED credentials email sent when an admin approves a new member
// account. Mirrors the decide-verification.ts pattern: re-checks
// portal_role='admin' on the cookie-bound session (never trusts the client),
// fetches the member's email server-side, then sends the shared
// `accountApprovedEmail` template through `deliverEmail` (src/lib/email.ts).
//
// Result: `{ ok: true }` only when the message was accepted for delivery.
// Otherwise `error` is one of `email_not_configured` (RESEND_API_KEY unset —
// nothing was sent), `no_email`, or `email_failed`. The approval itself is
// saved by the caller either way.
//
// PASSWORD DECISION: we do NOT email a plaintext password — Supabase stores
// credentials hashed, so we cannot recover it. The email tells the member their
// USERNAME IS THEIR EMAIL, links them to the sign-in page, and instructs them to
// sign in with the password they chose at signup (with a link to /forgot).
export async function sendApprovalCredentialsEmail(memberId: string): Promise<SendResult> {
  if (!memberId) return { ok: false, error: "bad_request" };

  // 1. Admin gate.
  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: caller } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminRole(caller?.portal_role)) return { ok: false, error: "forbidden" };

  // 2. Fetch the member's email server-side (service role — the username we
  //    email is authoritative, not supplied by the client).
  const admin = createSupabaseAdminClient();
  const { data: member } = await admin
    .from("profiles")
    .select("email,first_name")
    .eq("id", memberId)
    .maybeSingle();
  const to = member?.email || null;
  if (!to) return { ok: false, error: "no_email" };

  // 3. Shared template + delivery wrapper. The result is reported truthfully:
  //    `ok: true` ONLY when the provider accepted the message, so the approving
  //    admin is never told an email went out when it did not.
  const result = await deliverEmail({
    to,
    ...accountApprovedEmail({ firstName: member?.first_name as string | null, email: to }),
  });
  if (result.ok) return { ok: true };
  if (result.skipped) {
    return { ok: false, error: result.reason === "not_configured" ? "email_not_configured" : "no_email" };
  }
  return { ok: false, error: "email_failed" };
}
