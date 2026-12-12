"use client";

import Link from "next/link";
import { Mail, Menu, LogOut, ArrowLeft, Shield } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { Badge } from "@/components/ui/badge";
import { SignOutButton } from "@/components/sign-out-button";
import { NotificationBell } from "@/components/portal/notification-bell";
import type { Notification } from "@/lib/notifications";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "M";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (first + last).toUpperCase();
}

/**
 * Maroon top bar + white brand bar, matching the static portal chrome
 * The hamburger button (mobile only) toggles the
 * sidebar drawer owned by the shell.
 */
export function PortalTopbar({
  memberName,
  messageCount = 0,
  isAdmin = false,
  restricted = false,
  notificationCount = 0,
  notifications = [],
  menuOpen = false,
  onMenuToggle,
}: {
  memberName: string;
  messageCount?: number;
  isAdmin?: boolean;
  /**
   * Pending-approval account. The middleware holds it at /account/onboarding,
   * so links to pages it cannot open yet (Messages, Account Settings) would
   * only bounce back there: Messages is left out and the name opens registration.
   */
  restricted?: boolean;
  notificationCount?: number;
  notifications?: Notification[];
  menuOpen?: boolean;
  onMenuToggle: () => void;
}) {
  // The global focus outline is maroon, which disappears on the maroon bar: use white there.
  const bar = "min-h-10 min-w-10 justify-center focus-visible:outline-white";
  return (
    <>
      {/* Maroon top bar */}
      <div className="flex h-12 items-center justify-between gap-2 bg-brand px-3 md:px-6">
        <Link
          href="/"
          aria-label="Back to Site"
          className={`flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[13px] text-white/80 transition-colors hover:bg-white/10 hover:text-white ${bar}`}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Back to Site</span>
        </Link>

        <div className="flex items-center gap-1 sm:gap-2">
        {isAdmin && (
          <>
            <Link
              href="/admin"
              aria-label="Admin Console"
              className={`flex items-center gap-1.5 rounded bg-white/15 px-2.5 py-1.5 text-[13px] font-semibold text-white transition-colors hover:bg-white/25 ${bar}`}
            >
              <Shield className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Admin Console</span>
            </Link>
            <div className="h-6 w-px bg-white/15" aria-hidden />
          </>
        )}
        {!restricted && (
          <Link
            href="/account/messages"
            aria-label={messageCount > 0 ? `Messages (${messageCount} unread)` : "Messages"}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[13px] text-white/80 transition-colors hover:bg-white/10 hover:text-white ${bar}`}
          >
            <Mail className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Messages</span>
            {messageCount > 0 && <Badge className="bg-red-600">{messageCount}</Badge>}
          </Link>
        )}

        <NotificationBell count={notificationCount} items={notifications} />

        <div className="h-6 w-px bg-white/15" aria-hidden />

        <Link
          href={restricted ? "/account/onboarding" : "/account/settings"}
          aria-label={restricted ? `${memberName}, your registration` : `${memberName}, account settings`}
          className={`flex items-center gap-2 rounded px-2.5 py-1.5 text-[13px] font-medium text-white transition-colors hover:bg-white/10 ${bar}`}
        >
          <span
            className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/20 text-[11px] font-bold text-white"
            aria-hidden
          >
            {initials(memberName)}
          </span>
          <span className="hidden sm:inline">{memberName}</span>
        </Link>

        <div className="h-6 w-px bg-white/15" aria-hidden />

        <SignOutButton ariaLabel="Sign Out" className={`flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[13px] text-white/80 transition-colors hover:bg-white/10 hover:text-white ${bar}`}>
          <LogOut className="h-4 w-4 sm:hidden" aria-hidden />
          <span className="hidden sm:inline">Sign Out</span>
        </SignOutButton>
        </div>
      </div>

      {/* Brand bar — mirrors the main site header: maroon wordmark on a
          translucent cream surface with the same backdrop blur. */}
      <div className="flex h-14 items-center gap-3 border-b border-line bg-surface px-3 md:h-[72px] md:gap-4 md:px-6">
        <button
          type="button"
          onClick={onMenuToggle}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="portal-menu"
          className="inline-flex h-11 w-11 items-center justify-center rounded-md text-brand lg:hidden"
        >
          <Menu className="h-6 w-6" aria-hidden />
        </button>
        <Link href="/account" aria-label="Member portal home" className="flex min-h-10 shrink-0 items-center">
          <BrandLogo priority className="h-9 md:h-12" />
        </Link>
        <span className="hidden rounded-full border border-brand/20 bg-brand/[0.06] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-brand sm:inline-block">
          Member Portal
        </span>
        <p className="ml-auto hidden text-[11px] tracking-wide text-muted md:block">
          IC&amp;RC Member Board — Phoenix, Arizona
        </p>
      </div>
    </>
  );
}
