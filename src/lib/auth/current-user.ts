import { createHmac, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole, isSuperadminRole } from "@/lib/auth/roles";
import {
  USER_ID_HEADER,
  USER_ID_SIG_HEADER,
  identityHeaderSecret,
  identityMessage,
} from "@/lib/auth/identity-header";

// Read the authenticated member id WITHOUT calling getUser() in the Server
// Component. The middleware validated the session once and forwarded the id as
// the `x-user-id` header (see src/middleware.ts), so pages/layouts read it from
// there — avoiding the per-page token refresh that strands the browser's
// rotated refresh token and forces a re-login. A getUser() fallback keeps it
// correct for any route the middleware didn't tag (it never wrongly locks out).
//
// The header is trusted ONLY with a valid `x-user-id-sig` (HMAC with a
// server-side secret, set by the middleware). A bare `x-user-id` — which any
// client can send on a request that somehow bypasses the middleware — is
// ignored, so it can never impersonate a member.

/** The middleware-signed user id from the request headers, or null. */
function trustedHeaderUserId(): string | null {
  const h = headers();
  const id = h.get(USER_ID_HEADER);
  const sig = h.get(USER_ID_SIG_HEADER);
  const secret = identityHeaderSecret();
  if (!id || !sig || !secret) return null;
  const expected = createHmac("sha256", secret).update(identityMessage(id)).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "hex");
  } catch {
    return null;
  }
  if (given.length !== expected.length) return null;
  return timingSafeEqual(given, expected) ? id : null;
}

/** The signed-in member id from the (verified) middleware header, or null. */
export function optionalUserId(): string | null {
  return trustedHeaderUserId();
}

/**
 * The signed-in member id, or a redirect to /login. Verified-header fast-path
 * first; falls back to a validated getUser() so it's safe even off the matcher.
 */
export async function requireUserId(): Promise<string> {
  const fromHeader = trustedHeaderUserId();
  if (fromHeader) return fromHeader;
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  return user.id;
}

export type StaffViewer = {
  userId: string;
  role: "admin" | "superadmin";
  isSuperadmin: boolean;
  firstName: string | null;
  lastName: string | null;
};

/**
 * Page-level staff gate for everything under /admin. Call it at the top of an
 * admin page (not just in the layout: layouts are not re-rendered on client
 * navigation, and a page must not depend on the middleware alone). Resolves the
 * signed-in user, re-reads their portal_role on the cookie-bound (RLS) client
 * and redirects anyone who is not admin/superadmin: signed-out → /login,
 * signed-in non-staff → /account.
 */
export async function requireStaff(): Promise<StaffViewer> {
  const userId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("portal_role,first_name,last_name")
    .eq("id", userId)
    .maybeSingle();
  const role = profile?.portal_role as string | null | undefined;
  if (!profile || !isAdminRole(role)) redirect("/account");
  return {
    userId,
    role: role as "admin" | "superadmin",
    isSuperadmin: isSuperadminRole(role),
    firstName: profile.first_name ?? null,
    lastName: profile.last_name ?? null,
  };
}
