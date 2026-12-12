import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { TestingCheckoutButton } from "./testing-checkout-button";
import { paymentsEnabled } from "@/lib/feature-flags";
import { PaymentsPausedNotice } from "@/components/payments-paused-notice";
import { getProductBySlug } from "@/lib/catalog";
import { formatCents } from "@/lib/format";
import { logAndMask } from "@/lib/member-safe-error";
import { isTestingMode, testingCheckoutState, testingCheckoutTotalCents } from "@/lib/testing-requests";

export const dynamic = "force-dynamic";

export default async function TestingCheckoutPage({ searchParams }: { searchParams: { id?: string } }) {
  const memberId = await requireUserId();
  if (!searchParams.id) redirect("/account/testing");
  const admin = createSupabaseAdminClient();
  // The error is BOUND. A failed read resolves to { data: null, error } and
  // throws nothing, so dropping it here redirected the member — silently, with
  // no sentence — onto a page whose main offer is a new registration, and the
  // next thing they do is pay a second exam fee. See testingCheckoutState.
  const { data: request, error } = await admin
    .from("testing_requests")
    .select("id,exam_code,testing_mode,seeks_abcac_credential,credential_level,status")
    .eq("id", searchParams.id)
    .eq("member_id", memberId)
    .maybeSingle();
  if (error) logAndMask("account/testing/checkout:load", error);

  const state = testingCheckoutState({ readFailed: Boolean(error), request });
  if (state.kind !== "payable") {
    return <div className="mx-auto max-w-xl px-5 py-24"><div className="rounded-3xl border border-line bg-surface p-8 shadow-lg"><p className="text-sm font-semibold uppercase tracking-wider text-brand">Exam registration</p><h1 className="mt-3 text-2xl">{state.heading}</h1><p className="mt-4 text-muted">{state.body}</p><Link href="/account/testing" className="mt-7 inline-flex items-center justify-center rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white">Back to Exam Registration</Link></div></div>;
  }
  // `payable` is only returned for a row that was read; this says so to the typechecker.
  if (!request) redirect("/account/testing");

  // Priced from the catalog, not hand-typed: this page quoted "$225 / $275 plus
  // $150" in literals, so a catalog price change would have shown the member one
  // total and charged them another.
  const totalCents = isTestingMode(request.testing_mode)
    ? testingCheckoutTotalCents(
        request.testing_mode,
        Boolean(request.seeks_abcac_credential),
        (slug) => getProductBySlug(slug)?.price,
      )
    : null;
  return <div className="mx-auto max-w-xl px-5 py-24"><div className="rounded-3xl border border-line bg-surface p-8 text-center shadow-lg"><p className="text-sm font-semibold uppercase tracking-wider text-brand">Resume payment</p><h1 className="mt-3">{request.exam_code} Exam Registration</h1><p className="mt-3 text-muted">{request.testing_mode === "remote" ? "Remote-proctored" : "In-person"} exam{request.seeks_abcac_credential ? ` plus ${request.credential_level} certification processing` : ""}.</p><p className="mt-6 text-4xl font-bold text-brand">{totalCents === null ? "Total shown at checkout" : formatCents(totalCents)}</p>{paymentsEnabled ? <TestingCheckoutButton requestId={request.id} /> : <div className="mt-8 text-left"><PaymentsPausedNotice /></div>}</div></div>;
}
