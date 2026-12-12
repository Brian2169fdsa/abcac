import Link from "next/link";
import { Clock, HelpCircle, XCircle } from "lucide-react";
import type { AccountApprovalNotice } from "@/lib/account-approval";

/**
 * Tells a member where their registration stands, on every portal page a
 * not-yet-approved account can reach.
 *
 * Before this, the only account-status copy in the portal was the panel on
 * /account/onboarding and a line in the desktop sidebar — which is hidden
 * behind the drawer on a phone, and said "awaiting approval" even to someone
 * whose registration had been sent back for changes.
 *
 * The copy comes from describeAccountApproval() in @/lib/account-approval; this
 * component only renders it, so there is one wording to keep right.
 */
export function ApprovalStatusBanner({ notice }: { notice: AccountApprovalNotice }) {
  const warning = notice.tone === "warning";
  // `unknown` is not a waiting state — nothing is in a queue — so it does not
  // get the clock a member reads as "we are working on it".
  const Icon =
    notice.state === "changes_requested" ? XCircle : notice.state === "unknown" ? HelpCircle : Clock;
  return (
    <div
      role="status"
      className={`mb-6 rounded-xl border p-5 ${warning ? "border-amber-300 bg-amber-50 text-amber-900" : "border-line bg-surface text-ink"}`}
    >
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${warning ? "text-amber-600" : "text-brand"}`} aria-hidden />
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{notice.headline}</h2>
          <p className="mt-1 text-sm">{notice.detail}</p>
          <Link
            href={notice.actionHref}
            className="mt-2 inline-block text-sm font-semibold text-brand hover:text-brand-600"
          >
            {notice.actionLabel} →
          </Link>
        </div>
      </div>
    </div>
  );
}
