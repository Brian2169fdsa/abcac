// Shared, server-renderable badges for the content engine (calendar, list,
// item page). Labels and tones live in src/lib/content/display.ts so the
// client components can use the same ones.

import { platformLabel, platformShort, platformTone, statusLabel, statusTone } from "@/lib/content/display";

export function PlatformBadge({ platform, short }: { platform: string; short?: boolean }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${platformTone(platform)}`}
    >
      {short ? platformShort(platform) : platformLabel(platform)}
    </span>
  );
}

export function ContentStatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusTone(status)}`}
    >
      {statusLabel(status)}
    </span>
  );
}

/** Marks a post that promotes a blog article rather than standing alone. */
export function PromoBadge() {
  return (
    <span
      className="inline-block whitespace-nowrap rounded-full bg-bg px-2 py-0.5 text-[11px] font-semibold text-muted"
      title="Promotes a blog article"
    >
      promo
    </span>
  );
}
