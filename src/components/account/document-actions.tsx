"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { logAndMask } from "@/lib/member-safe-error";
import { MEMBER_WRITE_MISSED, writeLanded } from "@/lib/scoped-write";
import { Button } from "@/components/ui/button";

// The sentences a member reads when a write fails. Module constants so the copy
// is reviewable in one place and `logAndMask` can never be handed the
// provider's own text by accident.
const SAVE_FAILED =
  "We couldn't save that document type. A document ABCAC has already reviewed can no longer be edited — refresh the page to see where it stands, then try again.";
const DELETE_FAILED =
  "We couldn't delete that document. One ABCAC has already reviewed can no longer be removed — refresh the page to see where it stands.";
const SESSION_EXPIRED = "Your session has expired. Please sign in again, then try once more.";

/** The inline failure line shown under a control. Never a database sentence. */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="mt-1 text-xs text-red-600">
      {children}
    </p>
  );
}

// Editing/deleting is only offered for 'pending' documents by the caller —
// the guard_document_write / guard_document_delete triggers (migration 053)
// reject the write server-side once ABCAC has reviewed the document.
export function EditDocumentTypeForm({ id, currentType }: { id: string; currentType: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(currentType ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!value.trim()) { setError("Enter a document type."); return; }
    setError(null);
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setError(SESSION_EXPIRED); return; }
      const { data: changed, error: updErr } = await supabase.from("documents").update({ document_type: value.trim() }).eq("id", id).eq("member_id", user.id).select("id");
      if (updErr) throw updErr;
      // Migration 053's guard trigger raises, so a reviewed document arrives
      // here as `updErr`. An RLS refusal does not: it matches zero rows with no
      // error, and the form closed and the old type came back on refresh.
      if (!writeLanded(changed)) { setError(MEMBER_WRITE_MISSED); return; }
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(logAndMask("account/documents:edit-type", err, SAVE_FAILED));
    } finally {
      setLoading(false);
    }
  }

  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Edit</Button>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input value={value} onChange={(e) => setValue(e.target.value)} className="h-9 rounded-lg border border-line bg-bg px-2 text-sm" placeholder="Document type" />
      <Button size="sm" onClick={save} disabled={loading}>{loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Save"}</Button>
      <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
}

export function DeleteDocumentButton({ id, filePath }: { id: string; filePath: string | null }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function onDelete() {
    if (!confirm("Delete this document? This cannot be undone.")) return;
    setLoading(true);
    // Clear the previous failure so a successful retry does not leave a stale
    // line of red text under the button.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setNotice(SESSION_EXPIRED); return; }
      const { data: removed, error } = await supabase.from("documents").delete().eq("id", id).eq("member_id", user.id).select("id");
      // Migration 053's guard rejects a delete once ABCAC has reviewed the
      // document. The member reads DELETE_FAILED; the constraint name goes to
      // the console where staff and this repo's tests can still see it.
      if (error) { setNotice(logAndMask("account/documents:delete", error, DELETE_FAILED)); return; }
      // A zero-row delete MUST stop before the storage removal below, or the
      // surviving row is left pointing at a file that no longer exists.
      if (!writeLanded(removed)) { setNotice(MEMBER_WRITE_MISSED); return; }
      if (filePath) await supabase.storage.from("member-documents").remove([filePath]);
      router.refresh();
    } finally {
      setLoading(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-end">
      <Button size="sm" variant="ghost" onClick={onDelete} disabled={loading} className="text-red-600 hover:text-red-700">
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Delete"}
      </Button>
      {notice && <Notice>{notice}</Notice>}
    </span>
  );
}
