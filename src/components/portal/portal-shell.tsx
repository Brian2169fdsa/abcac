"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { PortalTopbar } from "@/components/portal/portal-topbar";
import { PortalSidebar } from "@/components/portal/portal-sidebar";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDrawerDialog } from "@/lib/use-drawer-dialog";
import type { Notification } from "@/lib/notifications";

/**
 * Portal chrome: maroon top bar + white brand bar, a fixed ~280px left sidebar
 * on desktop, and a slide-in drawer on mobile. Page content renders unchanged
 * in the main area.
 */
export function PortalShell({
  memberName,
  messageCount,
  isAdmin = false,
  restricted = false,
  notificationCount = 0,
  notifications = [],
  children,
}: {
  memberName: string;
  messageCount?: number;
  isAdmin?: boolean;
  /** Pending-approval account: sidebar shows only Home / Onboarding / Settings. */
  restricted?: boolean;
  notificationCount?: number;
  notifications?: Notification[];
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const pathname = usePathname();

  // Close the mobile drawer on navigation.
  useEffect(() => setDrawerOpen(false), [pathname]);

  // The drawer is a modal dialog while open: focus moves in and stays in, Escape
  // closes it, focus returns to the menu button, the page behind does not scroll.
  const drawerRef = useRef<HTMLDivElement>(null);
  useDrawerDialog(drawerOpen, () => setDrawerOpen(false), drawerRef, "(min-width: 1024px)");

  return (
    <div className="app-shell portal-shell min-h-screen bg-bg">
      {/* Fixed top + brand bars */}
      <div className="fixed inset-x-0 top-0 z-40">
        <PortalTopbar
          memberName={memberName}
          messageCount={messageCount}
          isAdmin={isAdmin}
          restricted={restricted}
          notificationCount={notificationCount}
          notifications={notifications}
          menuOpen={drawerOpen}
          onMenuToggle={() => setDrawerOpen((o) => !o)}
        />
      </div>

      {/* Spacer for the fixed chrome (top bar + brand bar heights). */}
      <div className="h-[104px] md:h-[120px]" aria-hidden />

      <div className="flex">
        {/* Desktop sidebar (fixed) */}
        <PortalSidebar isAdmin={isAdmin} restricted={restricted} className="fixed bottom-0 left-0 top-[120px] z-30 hidden lg:block" />

        {/* Mobile drawer + overlay */}
        {drawerOpen && (
          <div aria-hidden onClick={() => setDrawerOpen(false)} className="fixed inset-0 z-40 bg-black/50 lg:hidden" />
        )}
        {/* `invisible` while closed takes the off-canvas links out of the tab order
            and away from screen readers. */}
        <div
          ref={drawerRef}
          id="portal-menu"
          role={drawerOpen ? "dialog" : undefined}
          aria-modal={drawerOpen ? true : undefined}
          aria-label={drawerOpen ? "Member portal menu" : undefined}
          className={cn(
            "fixed bottom-0 left-0 top-0 z-50 flex w-[280px] max-w-[85vw] flex-col bg-surface shadow-xl duration-300 lg:hidden",
            // Opening: visible at once (so focus can move in). Closing: hidden only after the slide-out.
            drawerOpen ? "visible translate-x-0 transition-transform" : "invisible -translate-x-full transition-[transform,visibility]",
          )}
        >
          <div className="flex items-center justify-between border-b border-line py-2 pl-6 pr-3">
            <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-accent-strong">Menu</span>
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => setDrawerOpen(false)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-brand hover:bg-brand/[0.07]"
            >
              <X className="h-6 w-6" aria-hidden />
            </button>
          </div>
          <PortalSidebar isAdmin={isAdmin} restricted={restricted} className="min-h-0 w-full flex-1 border-r-0" onClose={() => setDrawerOpen(false)} />
        </div>

        {/* Main content */}
        <main id="main" className="min-w-0 flex-1 px-4 pb-24 pt-5 md:px-8 md:pb-24 md:pt-8 lg:ml-[280px]">
          {children}
        </main>
      </div>
    </div>
  );
}
