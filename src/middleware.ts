import { type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { isStaffRole } from "@/lib/auth/roles";
import { safeInternalPath } from "@/lib/portal-routing";
import { approvalRequired, isApprovalGateExempt } from "@/lib/account-approval";

// Single source of auth truth for the portal/admin areas.
//
// The middleware is the ONLY place that calls getUser() (and therefore the only
// place that may refresh/rotate the session). It then forwards the validated
// user id as the `x-user-id` request header, so downstream Server Components
// read the user from the header instead of each calling getUser() themselves.
// That eliminates two failure modes at once:
//   • the refresh-token-rotation desync (Server Components can't persist a
//     rotated token, so a per-page refresh would strand the browser's token and
//     force a re-login on the next navigation), and
//   • the `user!.id` crash (a null user from a failed per-page refresh used to
//     throw in layouts → the "A critical error has occurred" global error).
// Refreshed cookies are written onto BOTH request and response, and carried on
// redirects, per the canonical @supabase/ssr pattern.
export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const requestedPath = safeInternalPath(`${path}${request.nextUrl.search}`);

  const requestHeaders = new Headers(request.headers);
  // Strip any client-supplied spoof of our trusted header — on EVERY route, so a
  // future requireUserId() consumer outside /account|/admin can never be fed a
  // forged id.
  requestHeaders.delete("x-user-id");
  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const isGatedArea = path.startsWith("/account") || path.startsWith("/admin");
  if (!isGatedArea) return response;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (!url || !anonKey) return response;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request: { headers: requestHeaders } });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();
  // A redirect that carries the refreshed auth cookies.
  const redirectTo = (pathname: string, opts?: { next?: string }) => {
    const target = request.nextUrl.clone();
    target.pathname = pathname;
    target.search = "";
    if (opts?.next) target.searchParams.set("next", safeInternalPath(opts.next));
    const redirect = NextResponse.redirect(target);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  };

  if (!user && path.startsWith("/admin")) {
    return redirectTo("/login", { next: requestedPath });
  }

  if (!user && path.startsWith("/account")) {
    return redirectTo("/portal", { next: requestedPath });
  }

  // Gate the admin area to staff and above (defense-in-depth; the layout also
  // checks). `isStaffRole` lets the limited-staff tier IN; it does not let them
  // write — every mutating action gates on `isAdminRole`, and the database's
  // SELECT-only RLS policies for staff are the real enforcement.
  if (user && path.startsWith("/admin")) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("portal_role")
      .eq("id", user.id)
      .maybeSingle();
    if (!profile || !isStaffRole(profile.portal_role)) return redirectTo("/account");
  }

  // Gate unapproved members to the onboarding/approval flow.
  // Default ON: new public signups go through onboarding + staff approval.
  // Pre-provisioned members are already approved and never see the gate.
  // Set PORTAL_ACCOUNT_APPROVAL_REQUIRED=false for fully open self-service.
  // The exempt list lives in @/lib/account-approval (APPROVAL_GATE_EXEMPT_PATHS)
  // so the gate and the member-facing status copy cannot drift apart.
  if (
    approvalRequired(process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED) &&
    user &&
    path.startsWith("/account") &&
    !isApprovalGateExempt(path)
  ) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("account_status")
      .eq("id", user.id)
      .maybeSingle();
    if (profile && profile.account_status !== "approved") return redirectTo("/account/onboarding");
  }

  // Forward the validated user id to Server Components so they don't each call
  // getUser() (and don't each risk a token-rotating refresh they can't persist).
  // Rebuild the pass-through response so it carries BOTH the header and any
  // cookies refreshed above.
  if (user) {
    requestHeaders.set("x-user-id", user.id);
    const refreshed = response.cookies.getAll();
    response = NextResponse.next({ request: { headers: requestHeaders } });
    refreshed.forEach((cookie) => response.cookies.set(cookie));
  }

  return response;
}

export const config = {
  // Run on every page/API request (not static assets) so the x-user-id strip
  // above is universal; only /account and /admin go on to session validation.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|css|js|map|pdf|txt|xml|woff2?)$).*)"],
};
