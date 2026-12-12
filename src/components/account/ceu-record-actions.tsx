"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { logAndMask } from "@/lib/member-safe-error";
import { CEU_CATEGORIES } from "@/lib/ceu-compliance";

const field = "h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const CATEGORIES: readonly string[] = CEU_CATEGORIES;

// The sentences a member reads when a write fails. Module constants so the copy
// is reviewable in one place and `logAndMask` can never be handed the provider's
// own text by accident.
const SAVE_FAILED =
  "We couldn't save that CEU record. A record ABCAC has already reviewed can no longer be edited — refresh the page to see where it stands, then try again.";
const DELETE_FAILED =
  "We couldn't delete that CEU record. A record ABCAC has already reviewed can no longer be removed — refresh the page to see where it stands.";
const SESSION_EXPIRED = "Your session has expired. Please sign in again, then try once more.";

/** The inline failure line shown under a control. Never a database sentence. */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="mt-1 text-xs text-red-600">
      {children}
    </p>
  );
}

export interface CeuRecordForEdit {
  id: string;
  course_name: string | null;
  provider: string | null;
  hours: number | null;
  category: string | null;
  completion_date: string | null;
}

// Editing/deleting is only offered for 'pending' records by the caller — the
// guard_ceu_write / guard_ceu_delete triggers (migration 053) reject the
// write server-side once ABCAC has reviewed the record, so this is enforced
// even if a stale page tries it.
export function EditCeuForm({ record }: { record: CeuRecordForEdit }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    const get = (n: string) => (form.elements.namedItem(n) as HTMLInputElement)?.value.trim();
    const course = get("course"), provider = get("provider"), hours = get("hours"), category = get("category"), date = get("date");
    if (!course || !provider || !hours || !category || !date) { setError("Please complete all fields."); return; }
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError(SESSION_EXPIRED); return; }
      const { error: updErr } = await supabase
        .from("ceu_records")
        .update({ course_name: course, provider, hours: parseFloat(hours), category, completion_date: date })
        .eq("id", record.id)
        .eq("member_id", user.id);
      if (updErr) throw updErr;
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(logAndMask("account/ceus:edit-record", err, SAVE_FAILED));
    } finally {
      setLoading(false);
    }
  }

  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Edit</Button>;

  return (
    <form onSubmit={onSubmit} className="mt-3 space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Course / Workshop</span><input name="course" className={field} required defaultValue={record.course_name ?? ""} /></label>
        <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Provider</span><input name="provider" className={field} required defaultValue={record.provider ?? ""} /></label>
        <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Hours</span><input name="hours" type="number" min="0" step="0.5" className={field} required defaultValue={record.hours ?? ""} /></label>
        <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Category</span>
          <select name="category" className={field} required defaultValue={record.category ?? ""}>
            <option value="" disabled>— Select —</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Completion Date</span><input name="date" type="date" className={field} required defaultValue={record.completion_date ?? ""} /></label>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={loading}>{loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Save"}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}

export function DeleteCeuButton({ id }: { id: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function onDelete() {
    if (!confirm("Delete this CEU record? This cannot be undone.")) return;
    setLoading(true);
    // Clear the previous failure so a successful retry does not leave a stale
    // line of red text under the button.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setNotice(SESSION_EXPIRED); return; }
      const { error } = await supabase.from("ceu_records").delete().eq("id", id).eq("member_id", user.id);
      // Migration 053's guard rejects a delete once ABCAC has reviewed the
      // record. Its Postgres text names our tables back at the member and reads
      // as a crash, so it goes to the console and the member reads DELETE_FAILED.
      if (error) { setNotice(logAndMask("account/ceus:delete-record", error, DELETE_FAILED)); return; }
      router.refresh();
    } finally {
      setLoading(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-start">
      <Button size="sm" variant="ghost" onClick={onDelete} disabled={loading} className="text-red-600 hover:text-red-700">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Delete"}
      </Button>
      {notice && <Notice>{notice}</Notice>}
    </span>
  );
}
