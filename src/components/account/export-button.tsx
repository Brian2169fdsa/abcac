"use client";

// "Download my data (JSON)" on /account/profile.
//
// This was a plain `<a href="/api/account/export" download>`. The route refuses
// with 503 and no member data when any part of the record could not be read
// (see src/app/api/account/export/route.ts), but an anchor hands the response
// to the browser, which saves the refusal to disk as a .json file — the member
// then holds something that looks like the export of their ABCAC record and is
// not, with nothing on screen to say so. The export is the one file a member
// forwards to an employer or another certification board, so it is saved only
// when the route actually produced it; otherwise the reason is read here, on
// the page, where it stays legible (no alert(), per the portal rule).
//
// The decision itself lives in @/lib/account-export, with the copy; this file
// holds only the pending flag and the sentence.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { performExportDownload } from "@/lib/account-export";

function saveFile(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

export function ExportButton() {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function download(): Promise<void> {
    setProblem(null);
    setPending(true);
    // null means a file was saved; anything else is the plain sentence to show.
    const message = await performExportDownload({
      fetch: () =>
        fetch("/api/account/export", {
          headers: { Accept: "application/json" },
          cache: "no-store",
        }),
      save: saveFile,
    });
    setProblem(message);
    setPending(false);
  }

  return (
    <span className="inline-flex max-w-prose flex-col items-start gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="default"
        onClick={download}
        disabled={pending}
        aria-busy={pending}
      >
        {pending ? "Preparing your file…" : "Download my data (JSON)"}
      </Button>
      {problem && (
        <span role="alert" className="text-xs leading-snug text-red-600">
          {problem}
        </span>
      )}
    </span>
  );
}
