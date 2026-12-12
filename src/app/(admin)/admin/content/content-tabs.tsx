"use client";

// ABCAC — sub-navigation for the content engine, mirroring AutomationTabs so
// the section feels like the rest of the admin console.

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS: { label: string; href: string; exact?: boolean }[] = [
  { label: "Calendar", href: "/admin/content", exact: true },
  { label: "List", href: "/admin/content/list" },
  { label: "Topics", href: "/admin/content/topics" },
  { label: "ABCAC facts", href: "/admin/content/facts" },
  { label: "Settings", href: "/admin/content/settings" },
];

export function ContentTabs() {
  const pathname = usePathname();
  return (
    <nav className="mb-6 flex flex-wrap gap-1 border-b border-line" aria-label="Content sections">
      {TABS.map((t) => {
        const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            className={
              "-mb-px border-b-2 px-3.5 py-2 text-sm font-semibold transition-colors " +
              (active
                ? "border-brand text-brand"
                : "border-transparent text-muted hover:border-line hover:text-ink")
            }
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
