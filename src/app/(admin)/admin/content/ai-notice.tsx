// ABCAC — the standing notice at the top of every content engine screen.
//
// Staff should never be in doubt that what they are looking at is machine-
// generated, which model generated it, or that a person has to approve each
// item before the public can see it. So this sits above the page title on every
// content surface rather than being tucked into a help page.

import { WRITER_MODEL_NAME } from "@/lib/content/model";

export function AiNotice() {
  return (
    <div className="mb-5 flex flex-wrap items-start gap-x-3 gap-y-1 rounded-xl border border-info/25 bg-info/[0.06] px-4 py-3">
      <span className="rounded-full bg-info px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
        AI
      </span>
      <p className="min-w-0 flex-1 text-sm text-ink/85">
        <span className="font-semibold">
          This is an automated, AI-driven content system.
        </span>{" "}
        Articles and posts are planned and drafted by {WRITER_MODEL_NAME}. Every
        item is reviewed and approved by ABCAC staff before it can publish —
        nothing reaches the public on the model&apos;s own. Fees, CE hours,
        credential requirements and timelines may only be quoted from the
        confirmed ABCAC facts, never supplied by the model.
      </p>
    </div>
  );
}
