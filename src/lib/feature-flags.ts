// Both surfaces now run on real data (roster/tasks/analytics + report
// aggregates), so they default ON. Set the env var to "false" in Vercel to
// hide one temporarily.
export const agentWorkspaceEnabled =
  process.env.NEXT_PUBLIC_AGENT_WORKSPACE_ENABLED !== "false";

export const adminReportsDashboardEnabled =
  process.env.NEXT_PUBLIC_ADMIN_REPORTS_DASHBOARD_ENABLED !== "false";

/**
 * Online payments switch. Every Stripe entry point (portal Payments page,
 * invoice Pay Now, application fee links, exam / sync / reciprocity checkout,
 * and both checkout API routes) honours this. Set NEXT_PUBLIC_PAYMENTS_ENABLED
 * to "false" in Vercel to launch the credential/records portal before live
 * Stripe is verified; members see a clear "payments open soon" notice and can
 * still submit every form and request. Flip back on with no code change.
 */
export const paymentsEnabled = process.env.NEXT_PUBLIC_PAYMENTS_ENABLED !== "false";

export const PAYMENTS_PAUSED_TITLE = "Online payment opens shortly";
/**
 * What happens after the member pays offline. Part of the one paused-payments
 * message (below), so every pay surface says it once and in the same words.
 */
export const PAYMENTS_PAUSED_FOLLOW_UP =
  "When your check or money order arrives, ABCAC staff record it against this request and mark it paid. You do not need to submit anything again.";

/**
 * The single offline-payment message. Every surface that would show a pay
 * button renders this (via <PaymentsPausedNotice> / <OfflinePaymentNotice>);
 * do not write a second wording anywhere else.
 */
export const PAYMENTS_PAUSED_BODY =
  `Your form or request is saved and visible to ABCAC staff. Card payment in the portal is not switched on yet — you can pay by check or money order payable to "ABCAC" (PO Box 83165, Phoenix, AZ 85071) or wait for the notice that online payment is open. Nothing you submitted is lost. ${PAYMENTS_PAUSED_FOLLOW_UP}`;
