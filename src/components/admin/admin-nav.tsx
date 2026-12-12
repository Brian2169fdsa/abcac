"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { agentWorkspaceEnabled } from "@/lib/feature-flags";

/**
 * The queue counts beside the nav labels.
 *
 * `null` MEANS THE COUNT COULD NOT BE READ, and it is a separate state from 0
 * on purpose. Until this type allowed null, `countOf` in the admin layout
 * answered 0 for a failed count — supabase-js resolves a failed query, so
 * `const { count } = await q` hands back `count: null` with no throw, and
 * `count ?? 0` turned every read failure into an empty queue. Staff saw no
 * badge on Account Approvals and had no way to know whether that meant nobody
 * was waiting or that the count had failed. Those are the two states a queue
 * badge exists to tell apart.
 */
export type AdminCounts = {
  approvals: number | null;
  documents: number | null;
  ceus: number | null;
  requests: number | null;
  testing: number | null;
  /**
   * Member questions on application and exam threads that nobody at ABCAC has
   * read (migration 076). This is the count that says a member is waiting on a
   * human, so it sits on Applications, where the threads are answered.
   */
  messages: number | null;
};

type CountKey = keyof AdminCounts;

const ITEMS: { label: string; href: string; count?: CountKey }[] = [
  ...(agentWorkspaceEnabled ? [{ label: "AI Agent", href: "/admin/agent" }] : []),
  { label: "Dashboard", href: "/admin" },
  { label: "Inbox", href: "/admin/inbox" },
  { label: "Change Requests", href: "/admin/change-requests" },
  { label: "Automation", href: "/admin/automation" },
  { label: "Content", href: "/admin/content" },
  { label: "Account Approvals", href: "/admin/approvals", count: "approvals" },
  { label: "Documents", href: "/admin/documents", count: "documents" },
  { label: "CEU Review", href: "/admin/ceus", count: "ceus" },
  { label: "Applications", href: "/admin/applications", count: "messages" },
  { label: "Exam Registration", href: "/admin/testing", count: "testing" },
  { label: "Requests", href: "/admin/requests", count: "requests" },
  { label: "Members", href: "/admin/members" },
  { label: "Legacy Records", href: "/admin/legacy" },
  { label: "Messaging", href: "/admin/messaging" },
  { label: "Invoices", href: "/admin/invoices" },
  { label: "Announcements", href: "/admin/announcements" },
  { label: "Schedules", href: "/admin/schedules" },
  { label: "Search", href: "/admin/search" },
  { label: "Reports", href: "/admin/reports" },
  { label: "Finance", href: "/admin/finance" },
  { label: "Renewals", href: "/admin/renewals" },
  { label: "Compliance", href: "/admin/compliance" },
  { label: "Audit Log", href: "/admin/audit" },
];

/**
 * The count beside a queue label.
 *
 * Three states, not two. A real 0 draws nothing — there is genuinely nothing
 * waiting. `null` draws a dash, because the count FAILED and an absent badge
 * would tell staff the queue is empty. `undefined` (a key the layout did not
 * answer) also draws nothing.
 */
function CountBadge({ n }: { n: number | null | undefined }) {
  if (n === null) {
    return (
      <span
        title="This count could not be loaded. Open the queue to see what is in it."
        aria-label="count unavailable"
        className="ml-2 rounded-full border border-line px-1.5 py-0.5 text-[11px] font-semibold leading-none text-muted"
      >
        —
      </span>
    );
  }
  if (!n || n < 1) return null;
  return (
    <span className="ml-2 min-w-[20px] rounded-full bg-brand px-2 py-0.5 text-center text-[11px] font-bold leading-none text-white">
      {n}
    </span>
  );
}

export function AdminNav({ counts, onNavigate }: { counts: AdminCounts; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col" aria-label="Admin">
      {ITEMS.map((t) => {
        const active = t.href === "/admin" ? pathname === t.href : pathname.startsWith(t.href);
        // undefined, not 0, for an item with no count key: 0 and "no count"
        // are now different states and CountBadge treats them so.
        const n = t.count ? counts[t.count] : undefined;
        return (
          <Link
            key={t.href}
            href={t.href}
            onClick={onNavigate}
            className={cn(
              "flex items-center justify-between border-l-[3px] px-5 py-2.5 text-sm transition-colors",
              active
                ? "border-brand bg-brand/[0.07] font-semibold text-brand"
                : "border-transparent text-ink/75 hover:bg-brand/[0.05] hover:text-brand",
            )}
          >
            <span>{t.label}</span>
            <CountBadge n={n} />
          </Link>
        );
      })}
    </nav>
  );
}
