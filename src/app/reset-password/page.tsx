"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { AuthPageHeader } from "@/components/auth-page-header";
import { logAndMask } from "@/lib/member-safe-error";
import {
  RECOVERY_CHECK_FAILED,
  RECOVERY_LINK_UNUSABLE,
  RESET_GENERIC_ERROR,
  type RecoverySessionState,
  authErrorMessage,
  recoverySessionState,
} from "@/lib/auth-feedback";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

// The last step of the only route into a pre-created roster account: /forgot
// sends the email, /auth/callback turns the link into a session, and this page
// is where the password is actually set. Everything it tells the member has to
// be true, because the alternative is someone who holds a credential deciding
// the portal does not work.
export default function ResetPasswordPage() {
  const router = useRouter();
  const [state, setState] = useState<RecoverySessionState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    // /auth/callback exchanges the recovery code for a session cookie before
    // redirecting here, so there should be a user. getUser() REPORTS A MISSING
    // SESSION AS AN ERROR, and supabase-js resolves rather than throws, so the
    // error has to be bound and read: ignoring it meant a request that merely
    // failed (offline, 5xx) was shown as "this reset link is invalid", which
    // sent the member back to /forgot for another link that would fail the
    // same way. recoverySessionState() separates the two.
    let cancelled = false;
    (async () => {
      const supabase = createSupabaseBrowserClient();
      const { data, error: readError } = await supabase.auth.getUser();
      const next = recoverySessionState({ user: data?.user ?? null, error: readError });
      if (next === "check_failed") logAndMask("reset password session", readError, RECOVERY_CHECK_FAILED);
      if (!cancelled) setState(next);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading) return; // one password update per submit
    setError(null);
    const g = (n: string) => (e.currentTarget.elements.namedItem(n) as HTMLInputElement);
    const pw = g("pw").value;
    const pw2 = g("pw2").value;
    if (pw.length < 8) return setError("Password must be at least 8 characters.");
    if (pw !== pw2) return setError("Passwords do not match.");
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error: updateError } = await supabase.auth.updateUser({ password: pw });
      if (updateError) {
        // This branch used to hand the member the provider's own message
        // verbatim ("Auth session missing!", "New password should be different
        // from the old password"). CLAUDE.md: the real failure is logged, the
        // member reads one of our sentences.
        setError(logAndMask("reset password", updateError, authErrorMessage(updateError, RESET_GENERIC_ERROR)));
        setLoading(false);
        return;
      }
      setDone(true);
      setTimeout(() => { router.push("/account"); router.refresh(); }, 1500);
    } catch (err) {
      setError(logAndMask("reset password", err, RESET_GENERIC_ERROR));
      setLoading(false);
    }
  }

  return (
    <>
      <AuthPageHeader />
      <div className="mx-auto w-full max-w-md px-5 py-20">
        <h1 className="text-center">Set a new password</h1>
        {state === null ? (
          <p className="mt-4 text-center text-muted">Checking your reset link…</p>
        ) : done ? (
          <p role="status" className="mt-4 text-center text-success">Password updated. Taking you to your account…</p>
        ) : state === "ready" ? (
          <form onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
            <label className="block"><span className="mb-1.5 block text-sm font-semibold">New password</span><input name="pw" type="password" className={field} required autoComplete="new-password" placeholder="Min. 8 characters" /></label>
            <label className="block"><span className="mb-1.5 block text-sm font-semibold">Confirm password</span><input name="pw2" type="password" className={field} required autoComplete="new-password" /></label>
            {error && (
              <p role="alert" className="text-sm text-red-600">{error}</p>
            )}
            <Button type="submit" disabled={loading} aria-busy={loading} className="w-full" size="lg">
              {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Update Password"}
            </Button>
          </form>
        ) : state === "check_failed" ? (
          // NOT "your link is invalid": we do not know that, and saying it
          // would send someone whose link is fine round the loop again.
          <div role="alert" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p>{RECOVERY_CHECK_FAILED}</p>
            <p className="mt-3">
              <Link href="/reset-password" className="font-semibold">Try again</Link>
              {" · "}
              <Link href="/forgot" className="font-semibold">Request a fresh link</Link>
              {" · "}
              <Link href="/contact" className="font-semibold">Contact ABCAC</Link>
            </p>
          </div>
        ) : (
          <div role="alert" className="mt-6 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted">
            <p>{RECOVERY_LINK_UNUSABLE}</p>
            <p className="mt-3">
              <Link href="/forgot" className="font-semibold text-brand">Request a new link</Link> and open it in this
              browser. If you have never set a password, that same link is how you set your first one.
            </p>
          </div>
        )}
      </div>
    </>
  );
}
