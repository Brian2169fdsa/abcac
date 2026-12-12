"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { CEU_CATEGORIES } from "@/lib/ceu-compliance";
import {
  ALLOWED_CERTIFICATE_EXTENSIONS,
  CEU_SAVE_FAILED,
  CEU_SESSION_EXPIRED,
  submitCeuRecord,
  validateCeuSubmission,
  type CeuSubmissionFields,
} from "@/lib/ceu-submission";

const field = "h-11 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
// One list, shared with the edit form and the assistant tool schema.
const CATEGORIES: readonly string[] = CEU_CATEGORIES;
const ACCEPT = ALLOWED_CERTIFICATE_EXTENSIONS.map((e) => `.${e}`).join(",");

export function CeuSubmitForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Survives the form closing: the record WAS saved, only its certificate was
  // not, and that sentence has to stay on screen next to the collapsed button.
  const [notice, setNotice] = useState<string | null>(null);
  // `disabled={loading}` is a render away from being true, so it cannot by
  // itself stop a second submit — a repeated Enter key or a double-click
  // dispatched before React re-renders both reach this handler. The ref is set
  // synchronously, inside the same event, and is what actually makes a second
  // submission impossible. Two rows for one certificate is the failure it
  // prevents, and the duplicate check in submitCeuRecord covers the other
  // route to it (a lost response, then a retry).
  const inFlight = useRef(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlight.current) return;
    setError(null);
    setNotice(null);
    const form = e.currentTarget;
    const get = (n: string) => (form.elements.namedItem(n) as HTMLInputElement)?.value.trim() ?? "";
    const fields: CeuSubmissionFields = {
      course: get("course"),
      provider: get("provider"),
      hours: get("hours"),
      category: get("category"),
      date: get("date"),
    };
    const fileInput = form.elements.namedItem("file") as HTMLInputElement;
    const file = fileInput?.files?.[0] ?? null;

    const invalid = validateCeuSubmission(fields, file);
    if (invalid) {
      setError(invalid);
      return;
    }

    inFlight.current = true;
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError || !auth?.user) {
        setError(logAndMask("account/ceus:auth", authError, CEU_SESSION_EXPIRED));
        return;
      }

      const result = await submitCeuRecord(supabase, {
        memberId: auth.user.id,
        fields,
        file,
      });

      if (result.status === "rejected" || result.status === "failed") {
        // Both are already masked sentences: a validation line this repo wrote,
        // or CEU_SAVE_FAILED standing in for the provider's text. The form stays
        // open with the member's typing in it either way.
        setError(result.error);
        return;
      }

      form.reset();
      setOpen(false);
      if (result.status === "saved_without_certificate") setNotice(result.notice);
      router.refresh();
    } catch (err) {
      // Nothing below submitCeuRecord throws on a refused query — supabase-js
      // resolves those — so this catches the unexpected (a dropped connection
      // mid-upload, a client that failed to construct) and masks it like the
      // rest.
      setError(logAndMask("account/ceus:submit-record", err, CEU_SAVE_FAILED));
    } finally {
      setLoading(false);
      inFlight.current = false;
    }
  }

  if (!open) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Button onClick={() => setOpen(true)}>+ Log CEU Hours</Button>
        {notice && (
          <p role="alert" className="max-w-prose text-sm text-amber-700">
            {notice}
          </p>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="rounded-xl border border-line bg-surface p-6">
      <h3 className="mb-4">Log CEU Hours</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Course / Workshop</span><input name="course" className={field} required /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Provider</span><input name="provider" className={field} required /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Hours</span><input name="hours" type="number" min="0" step="0.5" className={field} required /></label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Category</span>
          <select name="category" className={field} required defaultValue="">
            <option value="" disabled>— Select —</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1.5 block text-sm font-semibold">Completion Date</span><input name="date" type="date" className={field} required /></label>
        <label className="block sm:col-span-2"><span className="mb-1.5 block text-sm font-semibold">Certificate (optional, PDF/JPG/PNG)</span><input name="file" type="file" accept={ACCEPT} className="text-sm" /></label>
      </div>
      {/* Announced the moment it appears: a member who submitted with the
          keyboard is not looking at the bottom of the form. */}
      <p role="alert" className="mt-3 text-sm text-red-600 empty:hidden">
        {error}
      </p>
      <div className="mt-4 flex gap-2">
        <Button type="submit" disabled={loading}>{loading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : "Submit"}</Button>
        <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
