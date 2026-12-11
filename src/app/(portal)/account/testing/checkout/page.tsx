import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { TestingCheckoutButton } from "./testing-checkout-button";
import { paymentsEnabled } from "@/lib/feature-flags";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";
import { formatFee, testingTotalCents } from "../pricing";

export const dynamic = "force-dynamic";
export const metadata = { title: "Exam Registration Payment" };

export default async function TestingCheckoutPage({ searchParams }: { searchParams: { id?: string } }) {
  const memberId = await requireUserId();
  if (!searchParams.id) redirect("/account/testing");
  const admin = createSupabaseAdminClient();
  const { data: request } = await admin.from("testing_requests").select("id,exam_code,testing_mode,seeks_abcac_credential,credential_level,status").eq("id", searchParams.id).eq("member_id", memberId).maybeSingle();
  if (!request || request.status !== "awaiting_payment") redirect("/account/testing");
  // Catalog price — the same products the checkout route charges (see ../pricing.ts).
  const total = formatFee(testingTotalCents(request));
  return (
    <div className="mx-auto max-w-xl px-5 py-24">
      <div className="rounded-3xl border border-line bg-surface p-8 text-center shadow-lg">
        <p className="text-sm font-semibold uppercase tracking-wider text-brand">{paymentsEnabled ? "Resume payment" : "Request saved"}</p>
        <h1 className="mt-3">{request.exam_code} Exam Registration</h1>
        <p className="mt-3 text-muted">
          {request.testing_mode === "remote" ? "Remote-proctored" : "In-person"} exam
          {request.seeks_abcac_credential ? ` plus ${request.credential_level ?? "ABCAC"} certification processing` : ""}.
        </p>
        {total ? (
          <p className="mt-6 text-4xl font-bold text-brand">{total}</p>
        ) : (
          <p className="mt-6 text-sm text-muted">The fee for this request could not be looked up. <Link href="/account/messages" className="font-semibold text-brand">Message ABCAC</Link> for the amount.</p>
        )}
        {paymentsEnabled ? (
          <TestingCheckoutButton requestId={request.id} />
        ) : (
          <div className="mt-8 text-left"><OfflinePaymentNotice /></div>
        )}
        <p className="mt-6 text-sm"><Link href="/account/testing" className="font-semibold text-brand">← Back to Exam Registration</Link></p>
      </div>
    </div>
  );
}
