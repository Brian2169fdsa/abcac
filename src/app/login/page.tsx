"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthPageHeader } from "@/components/auth-page-header";
import { siteConfig } from "@/lib/site-config";
import { safeInternalPath } from "@/lib/portal-routing";
import { logAndMask } from "@/lib/member-safe-error";
import {
  LOGIN_NO_PASSWORD_HINT,
  SIGNIN_GENERIC_ERROR,
  authErrorMessage,
  authLinkMessage,
} from "@/lib/auth-feedback";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeInternalPath(params.get("next"));
  const [loading, setLoading] = useState(false);
  // /auth/callback redirects here with ?error=… when an email link could not be
  // exchanged for a session (expired, already used, or opened on another device).
  // The copy for each reason lives in @/lib/auth-feedback, shared with the route
  // that sets it.
  const [error, setError] = useState<string | null>(authLinkMessage(params.get("error")));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return; // one sign-in per submit, however the submit was raised
    setError(null);
    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value.trim();
    const password = (form.elements.namedItem("password") as HTMLInputElement).value;
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        // Never echo the provider's own text at the member (CLAUDE.md); the
        // real failure goes to the browser console for support.
        setError(logAndMask("login", error, authErrorMessage(error)));
        setLoading(false);
        return;
      }
      router.push(next);
      router.refresh();
    } catch (err) {
      setError(logAndMask("login", err, SIGNIN_GENERIC_ERROR));
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-5 py-20">
      <h1 className="text-center">Member Login</h1>
      <p className="mt-2 text-center text-muted">Sign in to manage your {siteConfig.shortName} credentials.</p>
      <form onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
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
        {error && (
          <p role="alert" className="text-sm text-red-600">{error}</p>
        )}
        <Button type="submit" disabled={loading} aria-busy={loading} className="w-full" size="lg">
          {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Sign In"}
        </Button>
      </form>
      {/*
        Shown to everyone, always. A member off the legacy roster has an account
        with no password, so signInWithPassword answers exactly as it does for
        an address that was never registered — and "check your email and
        password" is the wrong instruction for them. Naming the possibility to
        every visitor tells them what to do while revealing nothing about any
        particular address; a message that appeared only for registered
        addresses would be an enumeration oracle. See src/lib/auth-feedback.ts.
      */}
      <p className="mt-6 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted">
        {LOGIN_NO_PASSWORD_HINT}{" "}
        <Link href="/forgot" className="font-semibold text-brand">Set a password</Link>
      </p>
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
    <>
      <AuthPageHeader />
      <Suspense fallback={<div className="px-5 py-20 text-center text-muted">Loading…</div>}>
        <LoginInner />
      </Suspense>
    </>
  );
}
