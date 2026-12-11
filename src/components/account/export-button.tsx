"use client";

import { buttonVariants } from "@/components/ui/button";

// Points at the complete export (src/app/(portal)/account/export/route.ts),
// which covers every member-readable table with staff-only columns removed.
export function ExportButton() {
  return (
    <a
      href="/account/export"
      className={buttonVariants({ variant: "outline", size: "default" })}
      download
    >
      Download my data (JSON)
    </a>
  );
}
