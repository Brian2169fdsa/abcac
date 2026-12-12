"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthPageHeader } from "@/components/auth-page-header";
import { logAndMask } from "@/lib/member-safe-error";
import { SIGNIN_GENERIC_ERROR, authErrorMessage } from "@/lib/auth-feedback";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

function ForgotInner() {
  const params = useSearchParams();
  // /auth/callback sends members here when a reset link could not be used —
  // most often because it expired or was opened on a different device than the
  // one that requested it (the one-time code is bound to that browser).
  const linkExpired = params.get("error") === "reset_link_invalid";
  // /signup hands the address it was given to this page so nobody has to type
  // it twice. It is pre-filled for EVERY arrival from /signup, registered or
  // not — the page must not become a way to check whether an address is on the
  // ABCAC roster, so the note below says "if" and never confirms anything
  // about the address in the URL. (A visitor can of course put any address in
  // that query string themselves; the note must not read as ABCAC asserting
  // that this one has an account.) See src/lib/auth-feedback.ts.
  const prefillEmail = params.get("email") ?? "";
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return; // one reset email per submit
    setError(null);
    const email = (e.currentTarget.elements.namedItem("email") as HTMLInputElement).value.trim();
    if (!email) return setError("Please enter your email.");
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
      });
      if (error) { setError(logAndMask("forgot password", error, authErrorMessage(error))); setLoading(false); return; }
      setSent(true);
    } catch (err) {
      setError(logAndMask("forgot password", err, SIGNIN_GENERIC_ERROR));
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-5 py-20">
      <h1 className="text-center">Reset your password</h1>
      {!sent && (
        <div className="mt-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted">
          Accounts were pre-created for everyone on the ABCAC certification roster, so if you have ever held a
          credential there is probably already an account under your address — even if you have never signed in and
          never chose a password. Send yourself the link below to set one, then sign in. Creating a second account
          will not work.
        </div>
      )}
      {linkExpired && !sent && (
        <div role="alert" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          That reset link is no longer valid. Links expire after a short time and must be opened on the same
          device and browser where you requested them. Enter your email below and we&apos;ll send a fresh one — then
          open it here.
        </div>
      )}
      {sent ? (
        // Deliberately non-committal: confirming whether the address is
        // registered would turn this form into a roster lookup.
        <p role="status" className="mt-4 text-center text-muted">
          If an account exists for that email, we&apos;ve sent a password reset link. Check your inbox, and your spam
          folder. Open the link in this browser — it will not work in another one. Nothing after a few minutes?{" "}
          <Link href="/contact" className="font-semibold text-brand">Contact ABCAC</Link> and staff will set your
          password with you.
        </p>
      ) : (
        <form onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
          <label className="block"><span className="mb-1.5 block text-sm font-semibold">Email</span><input name="email" type="email" className={field} required autoComplete="email" defaultValue={prefillEmail} /></label>
          {error && (
            <p role="alert" className="text-sm text-red-600">{error}</p>
          )}
          <Button type="submit" disabled={loading} aria-busy={loading} className="w-full" size="lg">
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
    <>
      <AuthPageHeader />
      <Suspense fallback={<div className="px-5 py-20 text-center text-muted">Loading…</div>}>
        <ForgotInner />
      </Suspense>
    </>
  );
}
