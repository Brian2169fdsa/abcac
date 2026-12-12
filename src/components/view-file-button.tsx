"use client";

import { useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { logAndMask } from "@/lib/member-safe-error";

// A failure here used to raise a browser dialog. Members read a line of text
// under the control instead, like the rest of the portal: a modal interruption
// loses their place on a page that may list a dozen files. The storage error
// itself goes to the console through logAndMask and never to the screen.
const OPEN_FAILED =
  "We couldn't open that file just now. Please try again, and contact ABCAC if it keeps happening.";

/** Opens a private storage file via a short-lived signed URL. */
export function ViewFileButton({ bucket, path, label = "View" }: { bucket: string; path: string; label?: string }) {
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  async function open() {
    setLoading(true);
    // Clear the previous failure so a successful retry leaves nothing behind.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 3600);
      if (error || !data) throw error ?? new Error("no signed url returned");
      window.open(data.signedUrl, "_blank");
    } catch (err) {
      setNotice(logAndMask("account/view-file", err, OPEN_FAILED));
    } finally {
      setLoading(false);
    }
  }
  return (
    <span className="inline-flex flex-col items-start">
      <button onClick={open} disabled={loading} className="text-sm font-semibold text-brand hover:text-brand-600 disabled:opacity-50">
        {loading ? "Opening…" : label}
      </button>
      {notice && <span role="status" className="mt-1 text-xs text-red-600">{notice}</span>}
    </span>
  );
}
