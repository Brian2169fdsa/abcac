import { type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { isAdminRole } from "@/lib/auth/roles";
import { safeInternalPath } from "@/lib/portal-routing";
import { IDENTITY_HEADERS, USER_ID_HEADER, USER_ID_SIG_HEADER, signUserId } from "@/lib/auth/identity-header";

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

  const isPublicPortalFeature = path === "/account/certification-sync" || path === "/account/forms";

  const requestHeaders = new Headers(request.headers);
  // Strip any client-supplied spoof of our trusted identity headers — on EVERY
  // route, so a requireUserId() consumer can never be fed a forged id. (Readers
  // additionally require the HMAC signature set below, so a request that never
  // reached this middleware cannot impersonate anyone either.)
  for (const name of IDENTITY_HEADERS) requestHeaders.delete(name);
  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const isGatedArea = path.startsWith("/account") || path.startsWith("/admin");
  // The sign-in gateway. A visitor who is ALREADY signed in has no use for
  // "Create an account or sign in": send them on to where they were going.
  // This is what a member hits right after signing in from the gateway — the
  // browser's router cache still holds "that page redirects to /portal" from
  // before the sign-in, so the post-login navigation lands back here.
  // Only checked when a Supabase session cookie is present, so an anonymous
  // visitor's gateway view costs no auth round-trip.
  const isGateway = path === "/portal" && request.cookies.getAll().some((cookie) => cookie.name.startsWith("sb-") && cookie.name.includes("-auth-token"));
  if (!isGatedArea && !isGateway) return response;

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

  if (isGateway) {
    if (!user) return response;
    const destination = new URL(safeInternalPath(request.nextUrl.searchParams.get("next")), request.nextUrl.origin);
    // Never bounce back to the gateway itself.
    if (destination.pathname === "/portal") destination.pathname = "/account";
    const redirect = NextResponse.redirect(destination);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  // A signed-out visitor reached a gated page through the client router (a
  // <Link> click or its prefetch) rather than by loading the page. Answering
  // that with the redirect below would be remembered by the browser's router
  // cache as "this page IS the gateway" for the next 30 seconds, so a visitor
  // who then signs in quickly was sent straight back to the gateway instead of
  // the page they asked for. An empty non-RSC answer makes the router do a
  // normal full-page load of the same address instead (which gets the
  // redirect), and nothing stale is kept.
  // Next strips its own RSC headers before middleware runs, so the request is
  // recognised by the browser's fetch metadata: script-initiated fetches send
  // `Sec-Fetch-Dest: empty`, page loads send `document`. A browser that sends
  // neither simply gets the redirect, as before.
  if (!user && isGatedArea && request.method === "GET" && request.headers.get("sec-fetch-dest") === "empty") {
    return new NextResponse(null, {
      status: 204,
      headers: { "cache-control": "no-store", vary: "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Sec-Fetch-Dest" },
    });
  }

  if (!user && path.startsWith("/admin")) {
    return redirectTo("/login", { next: requestedPath });
  }

  if (!user && path.startsWith("/account")) {
    return redirectTo("/portal", { next: requestedPath });
  }

  // Gate the admin area to admins (defense-in-depth; the layout also checks).
  if (user && path.startsWith("/admin")) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("portal_role")
      .eq("id", user.id)
      .maybeSingle();
    if (!profile || !isAdminRole(profile.portal_role)) return redirectTo("/account");
  }

  // Gate unapproved members to the onboarding/approval flow.
  // Default ON: new public signups go through onboarding + staff approval.
  // Pre-provisioned members are already approved and never see the gate.
  // Set PORTAL_ACCOUNT_APPROVAL_REQUIRED=false for fully open self-service.
  if (
    process.env.PORTAL_ACCOUNT_APPROVAL_REQUIRED !== "false" &&
    user &&
    path.startsWith("/account") &&
    path !== "/account/onboarding" &&
    !isPublicPortalFeature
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
  // The id is only forwarded together with its signature; without a server
  // secret nothing is forwarded and readers fall back to a validated getUser().
  if (user) {
    const signature = await signUserId(user.id);
    if (signature) {
      requestHeaders.set(USER_ID_HEADER, user.id);
      requestHeaders.set(USER_ID_SIG_HEADER, signature);
    }
    const refreshed = response.cookies.getAll();
    response = NextResponse.next({ request: { headers: requestHeaders } });
    refreshed.forEach((cookie) => response.cookies.set(cookie));
  }

  return response;
}

export const config = {
  // Run on EVERY request except Next's own build output, so the identity-header
  // strip above is universal; only /account and /admin go on to session
  // validation. Do NOT exclude paths by file extension here: a dynamic segment
  // matches anything (e.g. /admin/members/x.js, or a Server Action POSTed to
  // /blog/x.png), so an extension carve-out lets a request reach a real route —
  // with a client-supplied x-user-id intact — without this middleware running.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
