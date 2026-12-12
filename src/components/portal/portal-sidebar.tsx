"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Shield } from "lucide-react";
import {
  PORTAL_NAV,
  type PortalNavBadgeKey,
  type PortalNavGroup,
  type PortalNavItem,
} from "@/components/portal/portal-nav-config";
import { cn } from "@/lib/utils";
import { paymentsEnabled } from "@/lib/feature-flags";

/** Paid-only destinations that disappear from the nav while payments are paused. */
const PAID_ONLY_HREFS = new Set(["/account/certification-sync", "/account/payments"]);

/**
 * What a not-yet-approved member is OFFERED while staff review the account.
 *
 * Only /account/onboarding: the approval gate in middleware.ts (see
 * APPROVAL_GATE_EXEMPT_PATHS in @/lib/account-approval) redirects everything
 * else under /account straight back to it, so the "Home" and "Account Settings"
 * links this list used to carry were dead ends that bounced the member.
 *
 * THE GATE IS A CEILING, NOT A FLOOR. It also exempts /account/forms and
 * /account/certification-sync, and this list deliberately does not offer them:
 * both start work a member whose registration may yet be sent back should not
 * be invited into — a certification packet, and a Certification Sync request
 * that carries a fee (see CHECKOUT_ENFORCES_APPROVAL, which records that the
 * Stripe route does not check account_status at all). A member who needs one of
 * them before approval still has the link ABCAC sent them; nothing here blocks
 * the path. tests/member-write-truth.test.ts pins this list to the single entry
 * so widening it is a decision someone makes on purpose.
 */
const RESTRICTED_NAV: PortalNavGroup[] = [
  { heading: "Getting started", items: [{ label: "Your Registration", href: "/account/onboarding" }] },
];

/**
 * Decide whether a nav item is "active" for the current pathname.
 *
 * Home (/account) only matches exactly; every other route matches itself and
 * its sub-paths. When several sidebar items share a route (e.g. the three
 * Requests links all point at /account/requests), the first one in the group
 * wins so only a single highlight shows.
 */
function useActiveHref(): string | null {
  const pathname = usePathname();
  let best: string | null = null;
  for (const group of PORTAL_NAV) {
    for (const item of group.items) {
      const matches =
        item.href === "/account"
          ? pathname === "/account"
          : pathname === item.href || pathname.startsWith(item.href + "/");
      if (matches && (best === null || item.href.length > best.length)) {
        best = item.href;
      }
    }
  }
  return best;
}

/**
 * A count beside a nav label, or a dash when the count could not be read.
 *
 * THREE STATES, NOT TWO. `undefined` means nobody offered a count for this
 * item, so nothing is drawn. `null` means a count was attempted and FAILED —
 * drawn as a dash, because a sidebar that silently shows nothing is telling the
 * member there is nothing waiting, and a failed read is not evidence for that.
 * A real zero also draws nothing, which is the one case where "nothing" is
 * true. This is the same distinction the notification bell already makes with
 * `notificationsUnavailable`.
 */
function NavBadge({ count }: { count: number | null | undefined }) {
  if (count === undefined) return null;
  if (count === null) {
    return (
      <span
        title="This count could not be loaded just now. Open the page to see where things stand."
        aria-label="count unavailable"
        className="ml-2 rounded-full border border-line px-1.5 py-0.5 text-[11px] font-semibold leading-none text-muted"
      >
        —
      </span>
    );
  }
  if (count < 1) return null;
  return (
    <span
      aria-label={`${count} unread ${count === 1 ? "message" : "messages"}`}
      className="ml-2 min-w-[20px] rounded-full bg-brand px-2 py-0.5 text-center text-[11px] font-bold leading-none text-white"
    >
      {count}
    </span>
  );
}

function NavLink({
  item,
  active,
  variant,
  onNavigate,
  badge,
}: {
  item: PortalNavItem;
  active: boolean;
  variant: "home" | "link";
  onNavigate?: () => void;
  badge?: number | null;
}) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center justify-between gap-2 border-l-[3px] border-transparent transition-colors",
        variant === "home"
          ? "px-6 py-2.5 text-[15px] font-semibold text-ink/85"
          : "py-2.5 pl-7 pr-6 text-sm leading-snug text-muted",
        "hover:bg-brand/[0.05] hover:text-brand",
        active && "border-brand bg-brand/[0.07] font-semibold text-brand",
      )}
    >
      <span>{item.label}</span>
      <NavBadge count={badge} />
    </Link>
  );
}

export function PortalSidebar({
  open,
  onClose,
  isAdmin = false,
  restricted = false,
  approvalLabel = null,
  badges,
  className,
}: {
  open?: boolean;
  onClose?: () => void;
  isAdmin?: boolean;
  restricted?: boolean;
  /** Short approval-status wording from @/lib/account-approval, so a member whose
   *  registration was sent back is not told they are "awaiting approval". */
  approvalLabel?: string | null;
  /**
   * Counts for the nav items that declare a `badge` key. A missing key draws
   * nothing; `null` draws a dash, meaning the count failed. See NavBadge.
   */
  badges?: Partial<Record<PortalNavBadgeKey, number | null>>;
  className?: string;
}) {
  const activeHref = useActiveHref();
  const nav = restricted ? RESTRICTED_NAV : PORTAL_NAV;

  // Track the first item per shared href so duplicates don't all highlight.
  const seen = new Set<string>();

  return (
    <nav
      aria-label="Member portal"
      className={cn(
        "w-[280px] overflow-y-auto border-r border-line bg-surface py-5",
        className,
      )}
    >
      {isAdmin && (
        <Link
          href="/admin"
          onClick={onClose}
          className="mx-4 mb-4 flex items-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-600"
        >
          <Shield className="h-4 w-4" aria-hidden />
          Admin Console
        </Link>
      )}
      {restricted && (
        <p className="mx-4 mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="font-semibold">{approvalLabel ?? "Awaiting ABCAC approval"}.</span>{" "}
          The full portal opens once ABCAC staff approve your account.
        </p>
      )}
      {nav.map((group, gi) => (
        <div key={gi} className={cn(group.divider && "mt-2 border-t border-line pt-2")}>
          {group.heading && (
            <div className="px-6 pb-2 pt-5 text-[11px] font-bold uppercase tracking-[0.14em] text-accent-strong">
              {group.heading}
            </div>
          )}
          {group.items.filter((item) => paymentsEnabled || !PAID_ONLY_HREFS.has(item.href)).map((item) => {
            const isActiveHref = item.href === activeHref;
            const firstForHref = !seen.has(item.href);
            seen.add(item.href);
            const active = isActiveHref && firstForHref;
            return (
              <NavLink
                key={`${item.href}-${item.label}`}
                item={item}
                active={active}
                variant={item.href === "/account" && !group.heading ? "home" : "link"}
                onNavigate={onClose}
                /* Only the FIRST item for a shared href carries the badge, for
                   the same reason only the first carries the highlight: the
                   three Requests links all point at one page, and three copies
                   of one count would read as three times as much waiting. */
                badge={item.badge && firstForHref ? badges?.[item.badge] : undefined}
              />
            );
          })}
        </div>
      ))}
    </nav>
  );
}
