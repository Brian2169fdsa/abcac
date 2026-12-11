import { CheckCircle2 } from "lucide-react";
import { stripe, isStripeConfigured } from "@/lib/stripe";
import { CtaButton } from "@/components/cta-button";
import { isEmailConfigured } from "@/lib/email";

export const metadata = { title: "Payment Confirmed" };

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

export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: { session_id?: string };
}) {
  let productName: string | null = null;
  let isCeu = false;
  let isTesting = false;
  let portalReturnPath: keyof typeof portalDestinations = "/account/payments";
  // A delayed payment method (bank debit) completes checkout before the money
  // clears: Stripe sends the member here with payment_status "unpaid" and
  // confirms or fails the payment later. Do not call that "confirmed".
  let paymentPending = false;

  if (isStripeConfigured && searchParams.session_id) {
    try {
      const session = await stripe.checkout.sessions.retrieve(searchParams.session_id);
      productName = session.metadata?.product_name ?? null;
      paymentPending = session.payment_status === "unpaid";
      isCeu = Boolean(session.metadata?.ceu_note);
      isTesting = session.metadata?.payment_type === "testing";
      const requestedReturnPath = session.metadata?.portal_return_path;
      if (requestedReturnPath && requestedReturnPath in portalDestinations) {
        portalReturnPath = requestedReturnPath as keyof typeof portalDestinations;
      }
    } catch {
      // Ignore — show the generic confirmation.
    }
  }
  const destination = portalDestinations[portalReturnPath];

  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-14 text-center md:px-8 md:py-20">
      <CheckCircle2 className="mx-auto h-14 w-14 text-success" aria-hidden />
      <h1 className="mt-6">{paymentPending ? "Payment processing" : "Payment confirmed"}</h1>
      <p className="mt-4 text-lg text-muted">
        {paymentPending
          ? `Thank you. Your${productName ? ` ${productName}` : ""} payment has been submitted and your bank is still processing it. It is not marked paid yet: we will notify you in the member portal when it clears, or if it does not go through.`
          : `Thank you${productName ? ` for your ${productName} payment` : ""}. ${isEmailConfigured() ? "A receipt has been emailed to you." : "Your receipt is under Invoices & Receipts in your member account."}`}
      </p>

      <div className="mt-8 rounded-xl border border-line bg-surface p-5 text-left sm:p-6">
        <h2 className="text-lg">What happens next</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-muted">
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
              Make sure your workshop materials are attached to your workshop endorsement application in the
              Member Portal. Standard review turnaround is 4 weeks.
            </li>
          )}
          <li>
            You can view your {destination.record} and payment history in your member account.
          </li>
        </ul>
      </div>

      <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <CtaButton href={portalReturnPath} className="w-full sm:w-auto">
          {destination.label}
        </CtaButton>
        <CtaButton href="/account" variant="outline" className="w-full sm:w-auto">Go to Member Portal</CtaButton>
      </div>
    </div>
  );
}
