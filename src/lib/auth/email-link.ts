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
//     A GET of such a link does NOT verify it. The token is single-use, and
//     mail security scanners (Outlook Safe Links, Proofpoint, …) fetch every
//     link in a message before the person sees it; verifying on GET let the
//     scanner spend the token, and the person then got "invalid or expired".
//     So GET answers with a small page whose "Continue" button POSTs
//     token_hash / type / next to /auth/confirm, and only that POST verifies.
//   • PKCE — `?code=…`. Only the browser that requested the email holds the
//     verifier cookie; opened anywhere else the exchange fails and we say so
//     instead of dead-ending the person. (A scanner has no verifier either, so
//     these are still exchanged on GET.)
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

/**
 * The destination carried by a link. Templates that know it pass `next`
 * directly. The confirm-signup template cannot (Supabase templates only expose
 * the whole `emailRedirectTo` as `{{ .RedirectTo }}`), so it passes that URL as
 * `redirect_to` and the `next` inside it is used. Only the path is taken, and
 * it still goes through safeInternalPath, so an off-site value is ignored.
 */
export function emailLinkNext(next: string | null, redirectTo: string | null): string | null {
  if (next) return next;
  if (!redirectTo) return null;
  try {
    const inner = new URL(redirectTo, "https://placeholder.invalid").searchParams.get("next");
    return inner && safeInternalPath(inner, "") ? inner : null;
  } catch {
    return null;
  }
}

/** The one route the interstitial posts to (both /auth/confirm and /auth/callback render it). */
export const EMAIL_LINK_POST_PATH = "/auth/confirm";

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The page a `token_hash` link opens. It verifies nothing: the token only
 * travels on, in a form the person submits. No script and no auto-submit, so
 * a scanner that renders the page (or runs its JavaScript) still cannot spend
 * the token. Colours are the site's own (globals.css), inlined because a route
 * handler cannot use the app stylesheet.
 */
function continuePage(tokenHash: string, type: string, next: string | null): NextResponse {
  const setPassword = SET_PASSWORD_TYPES.has(type);
  const heading = setPassword ? "Choose your password" : "Continue to the member portal";
  const lead = setPassword
    ? "Press Continue to choose the password for your ABCAC member portal account."
    : "Press Continue to finish signing in to the ABCAC member portal.";
  const hidden = [
    ["token_hash", tokenHash],
    ["type", type],
    ...(next ? [["next", next]] : []),
  ]
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${heading} | ABCAC</title>
<style>
body{margin:0;background:#F7F3EE;color:#0D223F;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.5}
main{max-width:28rem;margin:0 auto;padding:5rem 1.25rem}
h1{margin:0;text-align:center;font-size:1.875rem;line-height:1.2}
.lead{margin:.5rem 0 0;text-align:center;color:#5A6673}
form{margin-top:2rem;padding:1.75rem;background:#FFFFFF;border:1px solid #F2F4F7;border-radius:.75rem}
button{display:block;width:100%;height:2.75rem;border:0;border-radius:.5rem;background:#7B1F1F;color:#FFFFFF;font:inherit;font-weight:600;cursor:pointer}
button:hover{background:#5E1717}
button:focus-visible{outline:2px solid #7B1F1F;outline-offset:2px}
.note{margin:1rem 0 0;font-size:.875rem;color:#5A6673}
</style>
</head>
<body>
<main>
<h1>${heading}</h1>
<p class="lead">${lead}</p>
<form method="post" action="${EMAIL_LINK_POST_PATH}">
${hidden}
<button type="submit">Continue</button>
<p class="note">This extra step keeps email security scanners from using up your link before you do. The link works once.</p>
</form>
</main>
</body>
</html>`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

/** Password links go back to /forgot so the person can request a fresh one; everything else lands on /login with an explanation. */
function failureRedirect(origin: string, isSetPassword: boolean, reason: string, status: 303 | 307): NextResponse {
  const target = isSetPassword ? "/forgot" : "/login";
  return NextResponse.redirect(`${origin}${target}?error=${encodeURIComponent(isSetPassword ? "reset_link_invalid" : reason)}`, status);
}

/**
 * POST /auth/confirm — the "Continue" button of the page above. This is the
 * only place a `token_hash` is verified. Redirects with 303 so the browser
 * follows with a GET.
 */
export async function handleEmailLinkPost(req: Request): Promise<NextResponse> {
  const { origin } = new URL(req.url);
  let form: FormData | null = null;
  try {
    form = await req.formData();
  } catch {
    form = null;
  }
  const field = (name: string) => {
    const value = form?.get(name);
    return typeof value === "string" && value ? value : null;
  };
  const tokenHash = field("token_hash");
  const type = field("type");
  const next = emailLinkDestination(tokenHash ? type : null, field("next"));
  const isSetPassword = next.startsWith(SET_PASSWORD_PATH);
  const failure = (reason: string) => failureRedirect(origin, isSetPassword, reason, 303);

  if (!tokenHash || !type || !OTP_TYPES.has(type)) return failure("link_invalid");

  try {
    const supabase = createSupabaseServerClient();
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: type as EmailOtpType });
    if (error) {
      console.warn("auth email link: otp verify failed:", error.message);
      return failure("link_invalid");
    }
  } catch (err) {
    console.error("auth email link error:", err);
    return failure("auth");
  }
  return NextResponse.redirect(`${origin}${next}`, 303);
}

export async function handleEmailLink(req: Request): Promise<NextResponse> {
  const { searchParams, origin } = new URL(req.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const requestedNext = emailLinkNext(searchParams.get("next"), searchParams.get("redirect_to"));
  const next = emailLinkDestination(tokenHash ? type : null, requestedNext);
  const isSetPassword = next.startsWith(SET_PASSWORD_PATH);

  const go = (path: string) => NextResponse.redirect(`${origin}${path}`);
  const failure = (reason: string) => failureRedirect(origin, isSetPassword, reason, 307);

  // A one-time token is never verified on GET (see the note at the top): show
  // the Continue page, which POSTs it to handleEmailLinkPost.
  if (tokenHash) {
    if (!type || !OTP_TYPES.has(type)) return failure("link_invalid");
    return continuePage(tokenHash, type, requestedNext);
  }

  // Supabase redirects here with ?error=…&error_code=otp_expired when ITS OWN
  // verify step rejected the link (expired, already used). There is no session
  // to forward, so explain instead of bouncing through a gated page.
  if (!code) {
    if (searchParams.get("error") || searchParams.get("error_code")) return failure("link_invalid");
    return go(next);
  }

  try {
    const supabase = createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.warn("auth email link: code exchange failed:", error.message);
      return failure("link_invalid");
    }
  } catch (err) {
    console.error("auth email link error:", err);
    return failure("auth");
  }
  return go(next);
}
