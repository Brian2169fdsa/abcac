import { handleEmailLink, handleEmailLinkPost } from "@/lib/auth/email-link";

// The URL the Supabase dashboard email templates point at:
//   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=…&next=…
// (exact template bodies: docs/ship/email-templates.md).
//
// GET never verifies the one-time token — mail scanners fetch links before the
// person does. It renders a page with a "Continue" button; the button POSTs
// here and POST does the verification (server-side, so the link still works on
// any device — unlike PKCE `?code=` links).
export async function GET(req: Request) {
  return handleEmailLink(req);
}

export async function POST(req: Request) {
  return handleEmailLinkPost(req);
}
