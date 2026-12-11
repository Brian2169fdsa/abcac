import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { safeInternalPath } from "@/lib/portal-routing";

// Shared handler for every link Supabase Auth emails to a person. Served at
// BOTH /auth/confirm (the URL the dashboard email templates use) and
// /auth/callback (the `redirectTo` / `emailRedirectTo` the app passes, and what
// older emails already in inboxes point at).
//
// Two link shapes arrive here:
//   • OTP  — `?token_hash=…&type=recovery|invite|signup|email_change|magiclink|email`
//     The token is verified server-side, so the link works in ANY browser or
//     device. This is the shape the dashboard templates in
//     docs/ship/email-templates.md produce.
//   • PKCE — `?code=…`. Only the browser that requested the email holds the
//     verifier cookie; opened anywhere else the exchange fails and we say so
//     instead of dead-ending the person.
//
// Recovery and invite links always land on the set-password page: the person
// has a session but no (known) password yet, so `next` is not honoured for them.

export const SET_PASSWORD_PATH = "/reset-password";

const OTP_TYPES: ReadonlySet<string> = new Set(["recovery", "invite", "signup", "email_change", "magiclink", "email"]);
const SET_PASSWORD_TYPES: ReadonlySet<string> = new Set(["recovery", "invite"]);

/** Where a verified link of this type should land. */
export function emailLinkDestination(type: string | null, next: string | null | undefined): string {
  if (type && SET_PASSWORD_TYPES.has(type)) return SET_PASSWORD_PATH;
  return safeInternalPath(next);
}

export async function handleEmailLink(req: Request): Promise<NextResponse> {
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = emailLinkDestination(tokenHash ? type : null, searchParams.get("next"));
  const isSetPassword = next.startsWith(SET_PASSWORD_PATH);

  const go = (path: string) => NextResponse.redirect(`${origin}${path}`);
  const failure = (reason: string) => {
    // Password links go back to /forgot so the person can request a fresh one;
    // everything else lands on /login with an explanation.
    const target = isSetPassword ? "/forgot" : "/login";
    return go(`${target}?error=${encodeURIComponent(isSetPassword ? "reset_link_invalid" : reason)}`);
  };

  // Supabase redirects here with ?error=…&error_code=otp_expired when ITS OWN
  // verify step rejected the link (expired, already used). There is no session
  // to forward, so explain instead of bouncing through a gated page.
  if (!code && !tokenHash) {
    if (searchParams.get("error") || searchParams.get("error_code")) return failure("link_invalid");
    return go(next);
  }

  try {
    const supabase = createSupabaseServerClient();
    if (tokenHash) {
      if (!type || !OTP_TYPES.has(type)) return failure("link_invalid");
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
      if (error) {
        console.warn("auth email link: otp verify failed:", error.message);
        return failure("link_invalid");
      }
    } else if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        console.warn("auth email link: code exchange failed:", error.message);
        return failure("link_invalid");
      }
    }
  } catch (err) {
    console.error("auth email link error:", err);
    return failure("auth");
  }
  return go(next);
}
