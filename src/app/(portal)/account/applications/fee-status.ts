// What the "Fee" line on Application Status says for one application (pure).
//
// "Paid" is an exact match: a paid payment_submissions row linked to this
// application. A renewal fee can also arrive another way — an invoice staff
// created separately, paid by check — and then no payment is linked to the
// application. Once staff approve that renewal the credential is extended and
// points back at the application (certifications.source_application_id, set by
// approveRenewal). Such an application is finished: it must not go on saying
// "Fee: Not recorded" or ask the member to pay.

export interface FeeApplication {
  id: string;
  app_type: string | null;
  status: string | null;
}

export type FeeStatus =
  | { kind: "paid"; label: "Paid" }
  | { kind: "settled"; label: "Settled — credential renewed" }
  | { kind: "not_recorded"; label: "Not recorded" };

/** True when this is an approved renewal whose credential has been renewed against it. */
export function isRenewalFulfilled(application: FeeApplication, fulfilledApplicationIds: ReadonlySet<string>): boolean {
  return application.app_type === "renewal" && application.status === "approved" && fulfilledApplicationIds.has(application.id);
}

export function feeStatusFor(args: {
  application: FeeApplication;
  /** A paid payment is linked to exactly this application. */
  paid: boolean;
  /** Ids of applications one of the member's credentials points back at. */
  fulfilledApplicationIds: ReadonlySet<string>;
}): FeeStatus {
  if (args.paid) return { kind: "paid", label: "Paid" };
  if (isRenewalFulfilled(args.application, args.fulfilledApplicationIds)) return { kind: "settled", label: "Settled — credential renewed" };
  return { kind: "not_recorded", label: "Not recorded" };
}

/**
 * Whether to ask the member to pay for this application: only while it is
 * submitted and undecided, and no payment is linked to it.
 */
export function showsPaymentPrompt(application: FeeApplication, paid: boolean): boolean {
  return (application.status === null || application.status === "submitted") && !paid;
}
