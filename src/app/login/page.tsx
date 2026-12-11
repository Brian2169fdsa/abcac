"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { siteConfig } from "@/lib/site-config";
import { safeInternalPath } from "@/lib/portal-routing";
import { scrubCredentialsFromUrl } from "@/lib/auth/credential-url";
import { friendlyAuthError } from "@/lib/auth/friendly-error";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

function LoginInner() {
  const params = useSearchParams();
  const next = safeInternalPath(params.get("next"));
  const [loading, setLoading] = useState(false);
  // /auth/callback redirects here with ?error=… when an email link could not be
  // exchanged for a session (invalid, expired or already used). Links from the
  // current email templates go through /auth/confirm and work on any device.
  const linkError = params.get("error");
  const linkMessage =
    linkError === "link_invalid"
      ? "That sign-in link is invalid, has expired, or has already been used. Sign in below, or request a new link."
      : linkError === "auth"
        ? "We couldn't complete that sign-in link. Please sign in with your email and password."
        : null;
  const [error, setError] = useState<string | null>(linkMessage);
  // The form stays disabled until React has taken it over, so an early click
  // can never fall through to a native browser submit; a password already in
  // the address bar (from an older build) is removed from it.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    scrubCredentialsFromUrl();
    setHydrated(true);
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        setError(friendlyAuthError(error));
        setLoading(false);
        return;
      }
      // Full navigation, not router.push + router.refresh: the client router
      // can replay a signed-out redirect it cached before the session cookie
      // existed, landing the member back on /portal?next=…. A document load
      // always reaches the server with the new cookie. `next` is already
      // constrained to a same-origin path by safeInternalPath (no open redirect).
      window.location.assign(next);
    } catch (err) {
      setError(friendlyAuthError(err));
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-5 py-20">
      <h1 className="text-center">Member Login</h1>
      <p className="mt-2 text-center text-muted">Sign in to manage your {siteConfig.shortName} credentials.</p>
      <form method="post" onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
        <div>
          <label htmlFor="email" className="mb-1.5 block text-sm font-semibold">Email</label>
          <input id="email" name="email" type="email" className={field} required autoComplete="email" />
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label htmlFor="password" className="block text-sm font-semibold">Password</label>
            <Link href="/forgot" className="text-xs font-semibold text-brand hover:text-brand-600">Forgot password?</Link>
          </div>
          <input id="password" name="password" type="password" className={field} required autoComplete="current-password" />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button type="submit" disabled={loading || !hydrated} className="w-full" size="lg">
          {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Sign In"}
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-muted">
        New to ABCAC? <Link href={`/signup${next && next !== "/account" ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-semibold text-brand">Create an account</Link>
      </p>
      <p className="mt-2 text-center text-sm text-muted">
        Need help? <Link href="/contact" className="font-semibold text-brand">Contact ABCAC</Link>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="px-5 py-20 text-center text-muted">Loading…</div>}>
      <LoginInner />
    </Suspense>
  );
}
