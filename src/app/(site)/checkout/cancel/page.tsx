import { XCircle } from "lucide-react";
import { CtaButton } from "@/components/cta-button";

export const metadata = { title: "Payment Cancelled" };

export default function CheckoutCancelPage() {
  return (
    <div className="mx-auto w-full max-w-2xl px-5 py-14 text-center md:px-8 md:py-20">
      <XCircle className="mx-auto h-14 w-14 text-muted" aria-hidden />
      <h1 className="mt-6">Payment cancelled</h1>
      <p className="mt-4 text-lg text-muted">
        No charge was made. Payments are made in the Member Portal. Sign in to try again whenever you&apos;re ready.
      </p>
      <div className="mt-8 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <CtaButton href="/account/payments" className="w-full sm:w-auto">Return to Member Portal</CtaButton>
        <CtaButton href="/contact" variant="outline" className="w-full sm:w-auto">Contact ABCAC</CtaButton>
      </div>
    </div>
  );
}
