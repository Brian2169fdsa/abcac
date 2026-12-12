import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { NameChangeForm, VerificationForm, ReciprocityForm, type VerifyCertOption } from "@/components/portal-forms";
import { ViewFileButton } from "@/components/view-file-button";
import { RequestsHistoryList, type RequestHistoryRow } from "@/components/account/requests-history-list";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { staffNote, verificationDecision } from "../staff-decisions";
import { PayReciprocityFeeButton } from "@/components/pay-reciprocity-fee-button";
import { paymentsEnabled } from "@/lib/feature-flags";
import { formatPrice, getProductBySlug } from "@/lib/catalog";
import Link from "next/link";

export const metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

export default async function RequestsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const uid = __authUserId;

  const [{ data: profile }, { data: nc }, { data: ver }, { data: rec }, { data: certs }, { data: otherCerts }] = await Promise.all([
    supabase.from("profiles").select("first_name,last_name").eq("id", uid).maybeSingle(),
    supabase.from("name_change_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("verification_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("reciprocity_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("certifications").select("id,cert_type,cert_number").eq("member_id", uid).order("issued_date", { ascending: false }),
    supabase.from("other_certifications").select("id,credential_title,issuing_board").eq("member_id", uid).order("issued_date", { ascending: false }),
  ]);
  const currentName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "";

  // Dynamic "Certification to verify" options: ALL member certs (issued + other).
  const certOptions: VerifyCertOption[] = [
    ...(certs ?? []).map((c) => ({
      value: `cert:${c.id}`,
      label: [c.cert_type, c.cert_number].filter(Boolean).join(" · "),
      certId: c.id as string,
    })),
    ...(otherCerts ?? []).map((c) => ({
      value: `other:${c.id}`,
      label: `${c.credential_title}${c.issuing_board ? ` (${c.issuing_board})` : ""}`,
      certId: null,
    })),
  ];

  const nameChangeRows: RequestHistoryRow[] = (nc ?? []).map((r) => ({
    id: r.id,
    label: <>→ {r.new_name}</>,
    status: r.status,
    submittedAt: r.submitted_at,
    trailing: r.doc_path ? (
      <ViewFileButton bucket="name-change-docs" path={r.doc_path} label="View ID" />
    ) : undefined,
    // Reviewer note / denial reason (name_change_requests.admin_notes).
    note: staffNote(r.admin_notes),
  }));

  // `select("*")` above on purpose: verification_requests.admin_notes arrives
  // with migration 059 and the page must keep working before it is applied.
  const verificationRows: RequestHistoryRow[] = (ver ?? []).map((r) => {
    const decision = verificationDecision(r);
    return {
      id: r.id,
      // With a staff note the note line is taken, so the outcome moves up here.
      label:
        decision.note && decision.outcome ? (
          <>
            {r.purpose} → {r.recipient_name}
            <span className="ml-2 text-xs font-semibold text-muted">Outcome: {decision.outcome}</span>
          </>
        ) : (
          `${r.purpose} → ${r.recipient_name}`
        ),
      status: r.status,
      submittedAt: r.submitted_at,
      trailing: r.letter_path ? (
        <ViewFileButton bucket="member-documents" path={r.letter_path} label="View Letter" />
      ) : undefined,
      // Staff note (admin_notes) when one was recorded — shown under the default
      // "Note from ABCAC" heading; otherwise the outcome the letter states.
      note: decision.note ?? decision.outcome,
      noteLabel: decision.note ? undefined : "Outcome",
    };
  });

  const reciprocityProduct = getProductBySlug("icrc-reciprocity-transfer");
  const reciprocityFeeLabel = reciprocityProduct ? formatPrice(reciprocityProduct) : null;
  const reciprocityRows: RequestHistoryRow[] = (rec ?? []).map((r) => {
    const dir =
      r.direction === "out_of_az" ? "OUT of AZ" : r.direction === "into_az" ? "INTO AZ" : r.direction ?? "";
    const pay =
      r.direction === "out_of_az" && r.payment_status && r.payment_status !== "none"
        ? ` · fee ${r.payment_status}`
        : "";
    return {
      id: r.id,
      label: `${dir}: ${r.credential ?? "Credential"} → ${r.destination ?? ""}${pay}`,
      status: r.status,
      submittedAt: r.submitted_at,
      // An outbound request whose transfer fee is still unpaid (checkout was
      // cancelled or abandoned) can be paid from here while it is still open.
      trailing:
        paymentsEnabled && r.direction === "out_of_az" && r.payment_status === "unpaid" && ["pending", "in_progress"].includes(r.status ?? "") ? (
          <PayReciprocityFeeButton requestId={r.id} feeLabel={reciprocityFeeLabel} />
        ) : !paymentsEnabled && r.direction === "out_of_az" && r.payment_status === "unpaid" && ["pending", "in_progress"].includes(r.status ?? "") ? (
          // Card payment off: no button, but say where the fee instructions are.
          <Link href="/account/payments" className="whitespace-nowrap text-xs font-semibold text-brand hover:underline">
            How to pay{reciprocityFeeLabel ? ` the ${reciprocityFeeLabel} fee` : ""}
          </Link>
        ) : undefined,
      // Reviewer note / denial reason (reciprocity_requests.admin_notes).
      note: staffNote(r.admin_notes),
    };
  });

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Requests" intro="Submit a name change, request a verification of certification, or start an IC&RC reciprocity transfer." />

      <Section compact id="name-change" title="Name Change">
        <div className="rounded-xl border border-line bg-surface p-6">
          <NameChangeForm currentName={currentName} />
          <RequestsHistoryList
            title="Submitted name changes"
            rows={nameChangeRows}
            emptyLabel="No name change requests submitted yet."
          />
        </div>
      </Section>

      <Section compact surface id="verification" title="Verification of Certification">
        <div className="rounded-xl border border-line bg-surface p-6">
          <VerificationForm certOptions={certOptions} />
          <RequestsHistoryList
            title="Verification requests"
            rows={verificationRows}
            emptyLabel="No verification requests submitted yet."
          />
        </div>
      </Section>

      <Section compact id="reciprocity" title="IC&RC Reciprocity">
        <div className="rounded-xl border border-line bg-surface p-6">
          <ReciprocityForm credentials={Array.from(new Set((certs ?? []).map((c) => c.cert_type).filter((t): t is string => Boolean(t))))} />
          <RequestsHistoryList
            title="Reciprocity transfers"
            rows={reciprocityRows}
            emptyLabel="No reciprocity transfers started yet."
          />
        </div>
      </Section>
    </>
  );
}
