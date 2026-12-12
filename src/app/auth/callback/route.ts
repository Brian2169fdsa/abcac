import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { safeInternalPath } from "@/lib/portal-routing";
import { linkNeedsPassword, verifiedLinkDestination } from "@/lib/auth-feedback";

// Handles Supabase email-confirmation, invite and password-recovery links:
// exchanges the one-time code for a cookie session, then forwards the member to
// wherever that kind of link should land.
//
// Two link shapes arrive here:
//   • PKCE  — `?code=…` (the browser that requested the link holds the verifier
//     cookie). Opening the email on ANOTHER device has no verifier, so the
//     exchange fails — we must surface that instead of dead-ending the member.
//   • OTP   — `?token_hash=…&type=recovery|signup|email|invite|magiclink`
//     (Supabase's non-PKCE templates and admin-generated links).
const OTP_TYPES: ReadonlySet<string> = new Set(["recovery", "signup", "email", "invite", "magiclink", "email_change"]);

export async function GET(req: Request) {
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = safeInternalPath(searchParams.get("next"));
  // Whoever followed a `recovery` or an `invite` link has no usable password:
  // one asked to reset it, the other has never had one
  // (scripts/invite-legacy-members.ts invite mode). Both must reach the
  // password form, and both belong on /forgot if the link will not verify —
  // /login is no use to someone with no password.
  //
  // The `type` test matters because the email templates are edited in the
  // Supabase dashboard, not here: a template that links to /auth/callback
  // without our `?next=` leaves `next` at its /account default, and this route
  // used to treat those links as an ordinary sign-in. A SUCCESSFUL reset or
  // invite link then signed the member in and dropped them on their dashboard
  // without ever asking for a password — which for a pre-created roster
  // account is a trap: no password is ever set, so the next visit is another
  // lock-out, with nothing having explained why.
  const isRecovery = linkNeedsPassword(type) || next.startsWith("/reset-password");
  const destination = verifiedLinkDestination({ isRecovery, next });

  const failure = (reason: string) => {
    // Recovery links go back to /forgot so the member can request a fresh one;
    // everything else lands on /login with an explanation. Every reason here is
    // one @/lib/auth-feedback has copy for.
    const target = isRecovery ? "/forgot" : "/login";
    return NextResponse.redirect(`${origin}${target}?error=${encodeURIComponent(reason)}`);
  };

  // Supabase rejects the link itself (expired / already used / wrong project)
  // by redirecting HERE with its own error params instead of a code. Without
  // this branch we fell through to `next` — a gated page — with no session, so
  // the member was bounced to /portal and never told why their link failed.
  const providerError = searchParams.get("error") ?? searchParams.get("error_code");
  if (providerError) {
    const expired = /expired/i.test(`${searchParams.get("error_code") ?? ""} ${searchParams.get("error_description") ?? ""}`);
    console.warn("auth callback: provider rejected the link:", providerError, searchParams.get("error_code") ?? "");
    return failure(isRecovery ? "reset_link_invalid" : expired ? "link_expired" : "link_invalid");
  }

  // No code and no token_hash at all: a truncated or rewritten link, or a bare
  // visit to this URL. This used to redirect to `next` regardless — a gated
  // page, with no session — so the member was bounced on by the middleware and
  // never told that their link was the problem.
  if (!code && !tokenHash) {
    console.warn("auth callback: link carried neither a code nor a token_hash");
    return failure(isRecovery ? "reset_link_invalid" : "link_incomplete");
  }

  try {
    const supabase = createSupabaseServerClient();
    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        console.warn("auth callback: code exchange failed:", error.message);
        return failure(isRecovery ? "reset_link_invalid" : "link_invalid");
      }
    } else if (tokenHash && type && OTP_TYPES.has(type)) {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
      if (error) {
        console.warn("auth callback: otp verify failed:", error.message);
        return failure(isRecovery ? "reset_link_invalid" : "link_invalid");
      }
    } else {
      return failure("link_invalid");
    }
  } catch (err) {
    console.error("auth callback error:", err);
    return failure(isRecovery ? "reset_link_invalid" : "auth");
  }
  return NextResponse.redirect(`${origin}${destination}`);
}
