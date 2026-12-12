// ABCAC — member account approval: one place that decides what a not-yet-
// approved account may reach, and what the member is told about it.
//
// A public signup lands in `profiles` with account_status='pending' (the
// handle_new_user trigger, migration 021). ABCAC staff then approve or reject it
// from /admin/approvals. Two things have to agree about that in-between state:
//
//   1. THE GATE. src/middleware.ts redirects a non-approved account away from
//      the portal to /account/onboarding, except for the paths listed in
//      APPROVAL_GATE_EXEMPT_PATHS below. The middleware imports that list from
//      here so the gate and this module can never drift apart.
//   2. THE MEMBER'S OWN VIEW OF IT. Until now the only place a member could see
//      where their registration stood was the panel on /account/onboarding, and
//      the sidebar told every blocked account — including a rejected one — that
//      it was "awaiting approval". describeAccountApproval() below is the single
//      source of that copy, rendered by the portal shell on every page a
//      not-yet-approved member can reach.
//
// Pure functions, no Supabase, no React — so the rules are unit-tested.

/** The three values `profiles.account_status` is allowed to hold (migration 007). */
export const ACCOUNT_STATUSES = ["pending", "approved", "rejected"] as const;

/**
 * Where a member's registration stands, as the member should see it.
 *
 * - `approved`                — full portal.
 * - `registration_incomplete` — signed up, has not submitted the onboarding form.
 * - `under_review`            — submitted, waiting on ABCAC staff.
 * - `changes_requested`       — staff rejected it with notes; the member resubmits.
 * - `on_hold`                 — account_status is some other value. Not a status
 *                               the app writes; treated as "not open yet" rather
 *                               than guessed at, so an unexpected value can never
 *                               read as approved.
 */
export type AccountApprovalState =
  | "approved"
  | "registration_incomplete"
  | "under_review"
  | "changes_requested"
  | "on_hold";

export interface AccountApprovalProfile {
  account_status?: string | null;
  account_submitted_at?: string | null;
  account_review_notes?: string | null;
}

/**
 * PORTAL_ACCOUNT_APPROVAL_REQUIRED gates the whole flow. Default ON — only the
 * explicit string "false" turns it off (matching middleware.ts), so a missing or
 * misspelled value keeps staff approval in force.
 */
export function approvalRequired(value: string | undefined | null): boolean {
  return value !== "false";
}

/** Paths a not-yet-approved account may still reach. THE GATE — middleware.ts
 *  imports this; everything else under /account redirects to onboarding.
 *  Exact matches only: /account/forms?workflow=… is in, /account/forms/x is not. */
export const APPROVAL_GATE_EXEMPT_PATHS = [
  "/account/onboarding",
  "/account/certification-sync",
  "/account/forms",
] as const;

export function isApprovalGateExempt(path: string): boolean {
  return (APPROVAL_GATE_EXEMPT_PATHS as readonly string[]).includes(path);
}

/**
 * WHAT A PENDING ACCOUNT CAN PAY — a recorded fact, not a rule this module
 * enforces.
 *
 * src/app/api/stripe/checkout/route.ts requires a signed-in member and nothing
 * else: it never reads account_status. A pending account that reaches a payable
 * page can therefore complete a Stripe checkout. Whether it should is an open
 * ABCAC policy question (see the workstream E report), so this constant only
 * records today's behaviour; tests/account-approval.test.ts holds the checkout
 * route to it, and whoever adds the gate flips this to true.
 */
export const CHECKOUT_ENFORCES_APPROVAL = false;

export function accountApprovalState(
  profile: AccountApprovalProfile | null | undefined,
  options: { approvalRequired: boolean },
): AccountApprovalState {
  // Gate off: every account has the full portal, so there is no status to show.
  if (!options.approvalRequired) return "approved";
  const status = (profile?.account_status ?? "approved").trim();
  if (status === "approved") return "approved";
  if (status === "rejected") return "changes_requested";
  if (status === "pending") {
    return profile?.account_submitted_at ? "under_review" : "registration_incomplete";
  }
  return "on_hold";
}

export interface AccountApprovalNotice {
  state: Exclude<AccountApprovalState, "approved">;
  /** Short enough for the sidebar. */
  label: string;
  headline: string;
  detail: string;
  tone: "info" | "warning";
  actionHref: string;
  actionLabel: string;
}

/** The member-facing copy for a state. `null` for an approved account — there is
 *  nothing to tell someone whose portal is already open. Never includes a
 *  database error or an internal status string. */
export function describeAccountApproval(
  state: AccountApprovalState,
  options: { reviewNotes?: string | null } = {},
): AccountApprovalNotice | null {
  if (state === "approved") return null;
  const notes = (options.reviewNotes ?? "").trim();
  switch (state) {
    case "registration_incomplete":
      return {
        state,
        label: "Registration not finished",
        headline: "Finish your registration",
        detail:
          "Your sign-in works, but ABCAC has not received your registration yet. Complete the short form and staff will review your account.",
        tone: "info",
        actionHref: "/account/onboarding",
        actionLabel: "Finish registration",
      };
    case "under_review":
      return {
        state,
        label: "Awaiting ABCAC approval",
        headline: "Your account is awaiting ABCAC approval",
        detail:
          "ABCAC staff are reviewing your registration and the certification numbers you reported. You will be emailed when your account is approved, and the full portal opens here.",
        tone: "warning",
        actionHref: "/account/onboarding",
        actionLabel: "Review what you submitted",
      };
    case "changes_requested":
      return {
        state,
        label: "Changes needed",
        headline: "Your registration needs changes before approval",
        detail: notes
          ? `ABCAC staff asked for changes: ${notes} Update your details and resubmit.`
          : "ABCAC staff asked for changes before your account can be approved. Update your details and resubmit.",
        tone: "warning",
        actionHref: "/account/onboarding",
        actionLabel: "Update and resubmit",
      };
    case "on_hold":
    default:
      return {
        state: "on_hold",
        label: "Account on hold",
        headline: "Your account is not open yet",
        detail:
          "Your portal account is not open yet. Please contact ABCAC and we will sort it out with you.",
        tone: "warning",
        actionHref: "/contact",
        actionLabel: "Contact ABCAC",
      };
  }
}
