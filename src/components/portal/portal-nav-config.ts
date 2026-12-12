// Grouped sidebar navigation for the member portal, mirroring the static
// portal. Each navigation item is mapped to its real
// Next.js /account/* route.

/**
 * Which count a nav item can carry, when the layout has one to give.
 *
 * A key here rather than a URL match: the sidebar should not have to know that
 * "/account/applications" is the page that owns application threads, and a
 * route rename should not silently drop the badge.
 */
export type PortalNavBadgeKey = "applicationThreads" | "testingThreads";

export type PortalNavItem = {
  label: string;
  href: string;
  /** Set when this item can show a count; the layout decides whether it does. */
  badge?: PortalNavBadgeKey;
};

export type PortalNavGroup = {
  /** Section heading shown above the group; omit for the standalone Home link. */
  heading?: string;
  /** Renders a divider/spacer above the group (the static "utility" block). */
  divider?: boolean;
  items: PortalNavItem[];
};

export const PORTAL_NAV: PortalNavGroup[] = [
  {
    items: [{ label: "Home", href: "/account" }],
  },
  {
    heading: "Profile",
    items: [
      { label: "Personal Information", href: "/account/profile" },
      { label: "Employment Information", href: "/account/experience" },
      { label: "Certificate & Wallet Card", href: "/account/certifications" },
    ],
  },
  {
    heading: "Certification",
    items: [
      { label: "Certification", href: "/account/certification" },
      { label: "Application Status", href: "/account/applications", badge: "applicationThreads" },
      { label: "Renewals", href: "/account/renewals" },
      { label: "Exam Registration", href: "/account/testing", badge: "testingThreads" },
      { label: "Document Upload", href: "/account/documents" },
      { label: "Continuing Education Unit Tracker", href: "/account/ceus" },
      { label: "Certification Sync", href: "/account/certification-sync" },
      { label: "Clinical Supervision", href: "/account/experience#supervision" },
    ],
  },
  {
    heading: "Requests",
    items: [
      { label: "Name Change Request", href: "/account/requests#name-change" },
      { label: "Verification of Certification", href: "/account/requests#verification" },
      { label: "IC&RC Reciprocity Request", href: "/account/requests#reciprocity" },
    ],
  },
  {
    divider: true,
    items: [
      { label: "Activity", href: "/account/activity" },
      { label: "Messages", href: "/account/messages" },
      { label: "Notifications", href: "/account/notifications" },
      { label: "Payments", href: "/account/payments" },
      { label: "Invoices & Receipts", href: "/account/invoices" },
      { label: "Account Settings", href: "/account/settings" },
    ],
  },
];
