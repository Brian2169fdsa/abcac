import { handleEmailLink } from "@/lib/auth/email-link";

// The URL the Supabase dashboard email templates point at:
//   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=…&next=…
// (exact template bodies: docs/ship/email-templates.md). The token is verified
// server-side, so these links work on any device — unlike PKCE `?code=` links.
export async function GET(req: Request) {
  return handleEmailLink(req);
}
