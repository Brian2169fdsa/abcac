import { CheckCircle2, Clock3, XCircle } from "lucide-react";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { CtaButton } from "@/components/cta-button";
import {
  CHECKOUT_OUTCOME_COPY,
  checkoutOutcome,
  showsNextSteps,
  type CheckoutOutcome,
} from "@/lib/checkout-outcome";

export const metadata = { title: "Payment Confirmed" };

/**
 * Never cached. This page is about ONE Stripe Checkout session, named in the
 * query string, so a prerendered copy would tell every payer whatever the build
 * machine saw — which is nothing.
 *
 * It was not pinned before, and it only avoided being prerendered by accident:
 * the `searchParams` read sits behind `isStripeConfigured`, so a build with
 * STRIPE_SECRET_KEY set accesses the query string (and Next makes the route
 * dynamic), while a build WITHOUT it never touches `searchParams` and Next
 * freezes the page as static content. Verified: building this tree with no
 * Stripe key emits a static /checkout/success.html. A deploy that lost the key
 * — which is also a deploy where nobody could pay — would have served every
 * member the same cached confirmation page.
 */
export const dynamic = "force-dynamic";

const portalDestinations = {
  "/account/testing": {
    label: "Track Exam Registration",
    record: "exam registration",
    next: "ABCAC staff will review your exam registration and complete your pre-registration with SMT.",
  },
  "/account/certification-sync": {
    label: "Track Certification Sync",
    record: "certification sync request",
    next: "ABCAC staff will review the dates and credentials attached to your synchronization request.",
  },
  "/account/requests": {
    label: "Track Reciprocity Request",
    record: "reciprocity request",
    next: "ABCAC staff will review the credential and destination attached to your reciprocity request.",
  },
  "/account/applications": {
    label: "Track Application",
    record: "application",
    next: "ABCAC staff will review the application packet and documents attached to this payment.",
  },
  "/account/payments": {
    label: "View Payments",
    record: "payment",
    next: "ABCAC staff will process the service request attached to this payment.",
  },
} as const;

const OUTCOME_ICON: Record<CheckoutOutcome, { Icon: typeof CheckCircle2; className: string }> = {
  paid: { Icon: CheckCircle2, className: "text-success" },
  processing: { Icon: Clock3, className: "text-brand" },
  incomplete: { Icon: XCircle, className: "text-muted" },
  unknown: { Icon: Clock3, className: "text-muted" },
};

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: { session_id?: string };
}) {
  let productName: string | null = null;
  let isCeu = false;
  let isTesting = false;
  let portalReturnPath: keyof typeof portalDestinations = "/account/payments";
  // What the money actually did. Decided from the session Stripe redirected the
  // member out of — never assumed from the fact that this page rendered. A
  // delayed payment method (ACH) completes the session BEFORE the money clears,
  // and the webhook skips such a session, so "payment confirmed" would be a
  // claim nothing had yet made true. See src/lib/checkout-outcome.ts.
  let outcome: CheckoutOutcome = "unknown";

  if (isStripeConfigured && searchParams.session_id) {
    try {
      const session = await stripe.checkout.sessions.retrieve(searchParams.session_id);
      outcome = checkoutOutcome(session);
      productName = session.metadata?.product_name ?? null;
      isCeu = Boolean(session.metadata?.ceu_note);
      isTesting = session.metadata?.payment_type === "testing";
      const requestedReturnPath = session.metadata?.portal_return_path;
      if (requestedReturnPath && requestedReturnPath in portalDestinations) {
        portalReturnPath = requestedReturnPath as keyof typeof portalDestinations;
      }
    } catch {
      // Ignore — "unknown" already says we could not confirm it.
    }
  }
  const destination = portalDestinations[portalReturnPath];
  const copy = CHECKOUT_OUTCOME_COPY[outcome];
  const { Icon, className } = OUTCOME_ICON[outcome];

  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-14 text-center md:px-8 md:py-20">
      <Icon className={`mx-auto h-14 w-14 ${className}`} aria-hidden />
      <h1 className="mt-6">{copy.title}</h1>
      <p className="mt-4 text-lg text-muted">{copy.lead(productName)}</p>

      {showsNextSteps(outcome) && (
        <div className="mt-8 rounded-xl border border-line bg-surface p-5 text-left sm:p-6">
          <h2 className="text-lg">What happens next</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-muted">
            {outcome === "processing" && (
              <li>
                Your {destination.record} moves into the ABCAC queue once your bank confirms the payment. We will
                email you either way.
              </li>
            )}
            {isTesting ? (
              <>
                <li>ABCAC staff will review your exam registration and complete your pre-registration with SMT.</li>
                <li>
                  We will notify you in the member portal and by email when pre-registration is complete. Then watch
                  for an email from Schroeder Measurement Technologies (SMT) with your scheduling instructions.
                </li>
              </>
            ) : (
              <li>{destination.next}</li>
            )}
            {isCeu && (
              <li>
                Submit your workshop materials to <span className="font-semibold text-ink">abcac@abcac.org</span>.
                Standard review turnaround is 4 weeks.
              </li>
            )}
            <li>
              You can view your {destination.record} and payment history in your member account.
            </li>
          </ul>
        </div>
      )}

      <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <CtaButton href={portalReturnPath} className="w-full sm:w-auto">
          {outcome === "incomplete" ? "Return and try again" : destination.label}
        </CtaButton>
        <CtaButton href="/account" variant="outline" className="w-full sm:w-auto">Go to My Account</CtaButton>
      </div>
    </div>
  );
}
