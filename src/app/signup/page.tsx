"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2, CheckCircle2, KeyRound } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button, buttonVariants } from "@/components/ui/button";
import { AuthPageHeader } from "@/components/auth-page-header";
import { cn } from "@/lib/utils";
import { siteConfig } from "@/lib/site-config";
import { safeInternalPath } from "@/lib/portal-routing";
import { logAndMask } from "@/lib/member-safe-error";
import {
  ACCOUNT_EXISTS_DETAIL,
  SIGNUP_GENERIC_ERROR,
  SIGNUP_PENDING_HEADLINE,
  SIGNUP_PENDING_NEW_DETAIL,
  classifySignUp,
} from "@/lib/auth-feedback";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const labelCls = "mb-1.5 block text-sm font-semibold";

const CERT_STATUS = [
  { value: "applying", label: "Applying for initial certification" },
  { value: "active_holder", label: "Active ABCAC certification holder" },
  { value: "reciprocity_transfer", label: "Transferring via IC&RC reciprocity" },
];

// Cert holders self-report the credential number(s) they already hold so an
// admin can verify before approving. Members can't write the certifications
// table (RLS, migration 013), so the numbers ride along in signUp metadata.
const NEEDS_CERT_NUMBERS = new Set(["active_holder", "reciprocity_transfer"]);
type CertEntry = { number: string; type: string };

function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const nextPath = safeInternalPath(params.get("next"));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  // The address that was submitted, so the "set a password instead" link can
  // carry it to /forgot. It is the member's own typing being handed back to
  // them, not a disclosure about whether that address is registered.
  const [submittedEmail, setSubmittedEmail] = useState("");
  const [certStatus, setCertStatus] = useState("applying");
  const [certEntries, setCertEntries] = useState<CertEntry[]>([{ number: "", type: "" }]);

  const showCertNumbers = NEEDS_CERT_NUMBERS.has(certStatus);

  function updateEntry(i: number, patch: Partial<CertEntry>) {
    setCertEntries((prev) => prev.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));
  }
  function addEntry() { setCertEntries((prev) => [...prev, { number: "", type: "" }]); }
  function removeEntry(i: number) { setCertEntries((prev) => prev.filter((_, idx) => idx !== i)); }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // The submit button is disabled while in flight; this guard also covers a
    // second submit raised any other way, so one signup cannot be sent twice.
    if (loading) return;
    setError(null);
    const f = e.currentTarget;
    const g = (n: string) => (f.elements.namedItem(n) as HTMLInputElement);
    const first = g("first").value.trim();
    const last = g("last").value.trim();
    const email = g("email").value.trim();
    const phone = g("phone").value.trim();
    const pw = g("pw").value;
    const pw2 = g("pw2").value;
    const terms = g("terms").checked;

    if (!first || !last || !email || !pw) return setError("Please complete all required fields.");
    if (pw.length < 8) return setError("Password must be at least 8 characters.");
    if (pw !== pw2) return setError("Passwords do not match.");
    if (!terms) return setError("Please agree to the Code of Ethics and Terms of Use.");

    // Normalize self-reported certification number(s).
    const cleaned = certEntries
      .map((c) => ({ number: c.number.trim(), type: c.type.trim() }))
      .filter((c) => c.number);
    if (showCertNumbers && cleaned.length === 0) {
      return setError("Please enter at least one certification number.");
    }
    // Compact text the admin reads; e.g. "12345 (AAC), 67890". Empty otherwise.
    const certNumbersText = cleaned
      .map((c) => (c.type ? `${c.number} (${c.type})` : c.number))
      .join(", ");

    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signUp({
        email,
        password: pw,
        options: {
          data: {
            first_name: first,
            last_name: last,
            phone,
            cert_status: certStatus,
            ...(certNumbersText ? { cert_numbers: certNumbersText } : {}),
          },
          emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        },
      });

      // Supabase answers a duplicate signup two different ways depending on the
      // project's "Confirm email" setting, and one of them looks like success.
      // classifySignUp() reads both — see src/lib/auth-feedback.ts.
      const outcome = classifySignUp({ error, user: data?.user ?? null, session: data?.session ?? null });
      if (outcome.kind === "account_exists" || outcome.kind === "confirm_email") {
        // ONE screen for both, deliberately. "That address already has an
        // account" on its own page would let anyone test addresses against the
        // ABCAC member list; Supabase obfuscates the duplicate signup for that
        // very reason and classifySignUp() has to see through it to avoid
        // promising an email that was never sent. The screen therefore states
        // both possibilities and offers both actions, and the outcome is NOT
        // logged here — a console line would be just as readable an oracle.
        // See the header of src/lib/auth-feedback.ts before changing this.
        setSubmittedEmail(email);
        setDone(true);
        setLoading(false);
        return;
      }
      if (outcome.kind === "error") {
        setError(logAndMask("signup", error ?? "signUp returned no user and no session", outcome.message));
        setLoading(false);
        return;
      }
      if (outcome.kind === "signed_in") {
        // Email confirmation is off for this project: the account is live and
        // the session is already in the browser. Go straight to the portal
        // instead of pointing at an inbox nothing was sent to.
        router.push(nextPath);
        router.refresh();
        return;
      }
    } catch (err) {
      setError(logAndMask("signup", err, SIGNUP_GENERIC_ERROR));
      setLoading(false);
    }
  }

  if (done) {
    const resetHref = submittedEmail ? `/forgot?email=${encodeURIComponent(submittedEmail)}` : "/forgot";
    return (
      <div className="mx-auto w-full max-w-md px-5 py-20">
        <CheckCircle2 className="mx-auto h-12 w-12 text-success" aria-hidden />
        <h1 className="mt-6 text-center">{SIGNUP_PENDING_HEADLINE}</h1>
        <p className="mt-4 text-muted">{SIGNUP_PENDING_NEW_DETAIL}</p>
        <div className="mt-5 rounded-lg border border-line bg-surface p-4">
          <p className="flex items-start gap-2 text-sm text-muted">
            <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-brand" aria-hidden />
            <span>{ACCOUNT_EXISTS_DETAIL}</span>
          </p>
          <Link href={resetHref} className={cn(buttonVariants({ size: "lg" }), "mt-4 w-full")}>
            Set a password instead
          </Link>
        </div>
        <p className="mt-6 text-center text-sm text-muted">
          <Link href={`/login?next=${encodeURIComponent(nextPath)}`} className="font-semibold text-brand">Go to sign in</Link>
        </p>
        <p className="mt-2 text-center text-sm text-muted">
          Stuck, or no longer have access to that inbox? <Link href="/contact" className="font-semibold text-brand">Contact ABCAC</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg px-5 py-16">
      <h1 className="text-center">Create your account</h1>
      <p className="mt-2 text-center text-muted">Join the {siteConfig.shortName} member portal.</p>
      <form onSubmit={onSubmit} className="mt-8 space-y-4 rounded-xl border border-line bg-surface p-7">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className={labelCls}>First name *</span><input name="first" className={field} required /></label>
          <label className="block"><span className={labelCls}>Last name *</span><input name="last" className={field} required /></label>
        </div>
        <label className="block"><span className={labelCls}>Email *</span><input name="email" type="email" className={field} required autoComplete="email" /></label>
        <label className="block"><span className={labelCls}>Phone</span><input name="phone" type="tel" className={field} placeholder="(480) 555-0123" /></label>
        <label className="block"><span className={labelCls}>I am…</span>
          <select
            name="cert_status"
            className={field}
            value={certStatus}
            onChange={(e) => setCertStatus(e.target.value)}
          >
            {CERT_STATUS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        {showCertNumbers && (
          <div className="rounded-lg border border-line bg-bg/40 p-4">
            <span className={labelCls}>Certification number(s) *</span>
            <p className="mb-3 text-xs text-muted">Enter the ABCAC/IC&amp;RC certification number(s) you currently hold so we can verify them. Add a credential type if you have more than one.</p>
            <div className="space-y-2">
              {certEntries.map((entry, i) => (
                <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1.5fr_auto]">
                  <input
                    className={field}
                    placeholder="Certification number"
                    value={entry.number}
                    onChange={(e) => updateEntry(i, { number: e.target.value })}
                    aria-label={`Certification number ${i + 1}`}
                  />
                  <input
                    className={field}
                    placeholder="Credential type (optional)"
                    value={entry.type}
                    onChange={(e) => updateEntry(i, { type: e.target.value })}
                    aria-label={`Credential type ${i + 1}`}
                  />
                  {certEntries.length > 1 && (
                    <Button type="button" variant="outline" size="sm" onClick={() => removeEntry(i)} aria-label={`Remove certification ${i + 1}`}>
                      Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={addEntry}>
              + Add another number
            </Button>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className={labelCls}>Password *</span><input name="pw" type="password" className={field} required autoComplete="new-password" placeholder="Min. 8 characters" /></label>
          <label className="block"><span className={labelCls}>Confirm *</span><input name="pw2" type="password" className={field} required autoComplete="new-password" /></label>
        </div>
        <label className="flex items-start gap-2 text-sm text-muted">
          <input name="terms" type="checkbox" className="mt-1 h-4 w-4" />
          <span>
            I agree to the ABCAC <Link href="/code-of-ethics" target="_blank" className="font-semibold text-brand hover:underline">Code of Ethics</Link>,{" "}
            <Link href="/terms" target="_blank" className="font-semibold text-brand hover:underline">Terms of Use</Link>, and{" "}
            <Link href="/privacy" target="_blank" className="font-semibold text-brand hover:underline">Privacy Policy</Link>.
          </span>
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-600">{error}</p>
        )}
        <Button type="submit" disabled={loading} aria-busy={loading} className="w-full" size="lg">
          {loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Create Account"}
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-muted">
        Already have an account? <Link href={`/login?next=${encodeURIComponent(nextPath)}`} className="font-semibold text-brand">Sign in</Link>
      </p>
    </div>
  );
}

export default function SignupPage() {
  return (
    <>
      <AuthPageHeader />
      <Suspense fallback={<div className="px-5 py-20 text-center text-muted">Loading…</div>}>
        <SignupForm />
      </Suspense>
    </>
  );
}
