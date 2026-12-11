"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { scrubCredentialsFromUrl } from "@/lib/auth/credential-url";
import { friendlyAuthError } from "@/lib/auth/friendly-error";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

function ForgotInner() {
  const params = useSearchParams();
  // /auth/confirm and /auth/callback send people here when a password link
  // could not be used: it expired, was already used, or (for older PKCE-style
  // links only) was opened in a different browser than the one that asked.
  const linkExpired = params.get("error") === "reset_link_invalid";
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    const email = (e.currentTarget.elements.namedItem("email") as HTMLInputElement).value.trim();
    if (!email) return setError("Please enter your email.");
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
      });
      if (error) { setError(friendlyAuthError(error)); setLoading(false); return; }
      setSent(true);
    } catch (err) {
      setError(friendlyAuthError(err));
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-5 py-20">
      <h1 className="text-center">Reset your password</h1>
      {linkExpired && !sent && (
        <div role="alert" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          That link is no longer valid. Password links expire after a short time and can be used only once.
          Enter your email below and we&apos;ll send you a fresh one.
        </div>
      )}
      {sent ? (
        <p className="mt-4 text-center text-muted">If an account exists for that email, we&apos;ve sent a password reset link. Check your inbox.</p>
      ) : (
        <form method="post" onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Email</span><input name="email" type="email" className={field} required autoComplete="email" /></label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" disabled={loading || !hydrated} className="w-full" size="lg">
            {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Send Reset Link"}
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm text-muted">
        <Link href="/login" className="font-semibold text-brand">Back to sign in</Link>
      </p>
    </div>
  );
}

export default function ForgotPasswordPage() {
  // useSearchParams requires a Suspense boundary for static prerendering.
  return (
    <Suspense fallback={<div className="px-5 py-20 text-center text-muted">Loading…</div>}>
      <ForgotInner />
    </Suspense>
  );
}
