import { handleEmailLink } from "@/lib/auth/email-link";

// The `redirectTo` / `emailRedirectTo` target the app hands to Supabase Auth
// (signup, forgot password, staff invite). Handles PKCE `?code=` links and —
// identically to /auth/confirm — `?token_hash=…&type=…` links, so emails that
// were sent before the dashboard templates changed keep working.
export async function GET(req: Request) {
  return handleEmailLink(req);
}
