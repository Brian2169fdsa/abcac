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
 * - `unknown`                 — THE PROFILE ROW COULD NOT BE READ. Not derived
 *                               from a row at all: the caller has to say so (see
 *                               `profileReadFailed` below), because a row that
 *                               holds nothing and a read that returned nothing
 *                               arrive at a caller looking identical and must
 *                               not be answered the same way.
 */
export type AccountApprovalState =
  | "approved"
  | "registration_incomplete"
  | "under_review"
  | "changes_requested"
  | "on_hold"
  | "unknown";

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
  options: {
    approvalRequired: boolean;
    /**
     * The profile read FAILED — `profile` is absent for that reason, not
     * because the account has no row or an empty column.
     *
     * supabase-js resolves a failed query as `{ data: null, error }` and throws
     * nothing, so a caller that destructures `data` alone hands this function a
     * `null` profile that is indistinguishable from a real row with nothing in
     * it. The `?? "approved"` default below is right for a real row — a null
     * `account_status` on an existing profile is legacy data from before
     * migration 021 and those accounts are open — but applying it to a failed
     * read told a pending, rejected or on-hold member that their account was
     * approved. So the two cases are separate INPUTS here rather than one
     * default: the caller binds `error` and says which it has.
     */
    profileReadFailed?: boolean;
  },
): AccountApprovalState {
  // Gate off: every account has the full portal, so there is no status to show
  // and nothing an unreadable row could mislead anyone about.
  if (!options.approvalRequired) return "approved";
  if (options.profileReadFailed) return "unknown";
  const status = (profile?.account_status ?? "approved").trim();
  if (status === "approved") return "approved";
  if (status === "rejected") return "changes_requested";
  if (status === "pending") {
    return profile?.account_submitted_at ? "under_review" : "registration_incomplete";
  }
  return "on_hold";
}

/**
 * Whether the sidebar drops to RESTRICTED_NAV and the member is offered only
 * what the gate allows.
 *
 * `unknown` keeps the full navigation. The two wrong answers to an unreadable
 * profile are opposite and both harmful: guessing "approved" hides the member's
 * own registration status from them, and guessing "restricted" shuts a
 * genuinely approved member out of their portal over a transient read error.
 * So the shell keeps the portal open — the middleware gate is what actually
 * enforces the restriction, and it re-reads the row on the next request — and
 * says plainly, in the banner, that the status could not be loaded.
 */
export function approvalRestrictsNavigation(state: AccountApprovalState): boolean {
  return state !== "approved" && state !== "unknown";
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

/**
 * Whether the portal shell shows the approval banner on `pathname`.
 *
 * The banner is the one piece of portal chrome that carries a LINK, so it is
 * also the only way out of the restricted portal. It used to be suppressed on
 * /account/onboarding outright — and that is the only page the gate lets a
 * not-yet-approved account open, so the way out was hidden precisely where it
 * was the only thing on offer. A member in `under_review` had nowhere to click
 * at all: the sidebar's single link points at the page they are on, the portal
 * renders no footer, /account/messages is behind the gate, and the
 * change-request widget answers a member 403.
 *
 * The real rule is narrower than "not on onboarding": hide the banner only when
 * its own action would send the member to the page they are already reading.
 * That still skips it for `registration_incomplete` and `changes_requested` on
 * /account/onboarding, where the form below IS the action it names, and it
 * keeps it for every state whose action is /contact.
 */
export function showsApprovalBanner(
  notice: AccountApprovalNotice | null,
  pathname: string,
): boolean {
  if (!notice) return false;
  return notice.actionHref !== pathname;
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
    case "unknown":
      // Says only what is true: we could not check. It claims nothing about
      // where the registration stands in either direction, and it is `info`
      // rather than `warning` because nothing has happened to the account —
      // alarming a member over our own failed read would be its own untruth.
      return {
        state,
        label: "Account status unavailable",
        headline: "We could not check your account status just now",
        detail:
          "Your portal is open and nothing on your account has changed. We could not load where your "
          + "registration stands, so this page is not showing it. Refresh in a moment, and contact "
          + "ABCAC if it keeps happening.",
        tone: "info",
        actionHref: "/contact",
        actionLabel: "Contact ABCAC",
      };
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
      // The action is /contact, not /account/onboarding. A member waiting on
      // review can reach exactly one portal page — onboarding — and the panel
      // there replaces the form with a status message, so "Review what you
      // submitted" pointed at the page they were already on and showed them
      // none of it. /contact is public (the middleware gates only /account and
      // /admin), so it is reachable while the account is closed, and it is the
      // only way out of the wait that does not depend on staff acting first.
      return {
        state,
        label: "Awaiting ABCAC approval",
        headline: "Your account is awaiting ABCAC approval",
        detail:
          "ABCAC staff are reviewing your registration and the certification numbers you reported. You will be emailed when your account is approved, and the full portal opens here. If you need to reach someone in the meantime, contact ABCAC.",
        tone: "warning",
        actionHref: "/contact",
        actionLabel: "Contact ABCAC",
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
