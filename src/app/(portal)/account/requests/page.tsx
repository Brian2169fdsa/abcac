import { requireUserId } from "@/lib/auth/current-user";
import { Section } from "@/components/section";
import { PageHero } from "@/components/page-hero";
import { NameChangeForm, VerificationForm, ReciprocityForm, type VerifyCertOption } from "@/components/portal-forms";
import { ViewFileButton } from "@/components/view-file-button";
import { RequestsHistoryList, type RequestHistoryRow } from "@/components/account/requests-history-list";
import { ReciprocityPayButton } from "@/components/account/reciprocity-pay-button";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { currentLegalName, reciprocityStaffStatus } from "@/lib/request-rules";

export const metadata = { title: "Requests" };
export const dynamic = "force-dynamic";

export default async function RequestsPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const uid = __authUserId;

  const reads = await Promise.all([
    supabase.from("profiles").select("first_name,middle_name,last_name").eq("id", uid).maybeSingle(),
    supabase.from("name_change_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("verification_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("reciprocity_requests").select("*").eq("member_id", uid).order("submitted_at", { ascending: false }),
    supabase.from("certifications").select("id,cert_type,cert_number").eq("member_id", uid).order("issued_date", { ascending: false }),
    supabase.from("other_certifications").select("id,credential_title,issuing_board").eq("member_id", uid).order("issued_date", { ascending: false }),
  ]);
  const [
    { data: profile },
    { data: nc },
    { data: ver },
    { data: rec },
    { data: certs },
    { data: otherCerts },
  ] = reads;
  // Six reads build three histories and one credential picker. Dropping their
  // errors meant a failed read rendered as "No reciprocity transfers started
  // yet" — a member who reads that about a transfer they paid $150 for files it
  // again. Say the histories could not be loaded, in one plain sentence, and
  // never show the Postgres text (same convention as /account/renewals).
  const readError = reads.find((r) => r.error)?.error ?? null;
  const loadError = readError
    ? logAndMask("account/requests:load", readError, MEMBER_LOAD_ERROR)
    : null;
  // The name the portal holds today, or null when it holds none — the form
  // refuses to file a name change it cannot state a "current" name for.
  const currentName = currentLegalName(profile);

  // The credentials this member holds: ABCAC-issued certifications plus the
  // ones they recorded from other boards. Verification may name any of them;
  // an out-of-Arizona transfer may only move an ABCAC-issued one.
  const certOptions: VerifyCertOption[] = [
    ...(certs ?? []).map((c) => ({
      value: `cert:${c.id}`,
      label: [c.cert_type, c.cert_number].filter(Boolean).join(" · "),
      certId: c.id as string,
      kind: "issued" as const,
    })),
    ...(otherCerts ?? []).map((c) => ({
      value: `other:${c.id}`,
      label: `${c.credential_title}${c.issuing_board ? ` (${c.issuing_board})` : ""}`,
      certId: null,
      kind: "other" as const,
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
  }));

  const verificationRows: RequestHistoryRow[] = (ver ?? []).map((r) => ({
    id: r.id,
    label: `${r.purpose} → ${r.recipient_name}`,
    status: r.status,
    submittedAt: r.submitted_at,
    trailing: r.letter_path ? (
      <ViewFileButton bucket="member-documents" path={r.letter_path} label="View Letter" />
    ) : undefined,
  }));

  const reciprocityRows: RequestHistoryRow[] = (rec ?? []).map((r) => {
    const dir =
      r.direction === "out_of_az" ? "OUT of AZ" : r.direction === "into_az" ? "INTO AZ" : r.direction ?? "";
    const staffStatus = reciprocityStaffStatus(r);
    const pay =
      r.direction === "out_of_az" && r.payment_status && r.payment_status !== "none"
        ? ` · fee ${r.payment_status}`
        : "";
    return {
      id: r.id,
      label: `${dir}: ${r.credential ?? "Credential"} → ${r.destination ?? ""}${pay}`,
      // Members see the same wait staff see: an unpaid transfer fee is what the
      // request is waiting on, not the review.
      status: staffStatus.label,
      submittedAt: r.submitted_at,
      // The one thing an "Awaiting payment" transfer was missing: a way to pay
      // it. `awaitingPayment` is the same predicate the admin queue reads, and
      // its own comment names the two ways a member lands here — an abandoned
      // Stripe Checkout, or a checkout that never started.
      trailing: staffStatus.awaitingPayment ? <ReciprocityPayButton requestId={r.id} /> : undefined,
    };
  });

  return (
    <>
      <PageHero eyebrow="Member Portal" title="Requests" intro="Submit a name change, request a verification of certification, or start an IC&RC reciprocity transfer." />

      {loadError && (
        <Section compact>
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} The histories below are incomplete while that is true, so do not re-file a
            request on the strength of an empty list.
          </div>
        </Section>
      )}

      <Section compact id="name-change" title="Name Change">
        <div className="rounded-xl border border-line bg-surface p-6">
          <NameChangeForm currentName={currentName} />
          <RequestsHistoryList
            title="Submitted name changes"
            rows={nameChangeRows}
            emptyLabel={
              loadError
                ? "Your name change requests could not be loaded just now, so none are listed here."
                : "No name change requests submitted yet."
            }
          />
        </div>
      </Section>

      <Section compact surface id="verification" title="Verification of Certification">
        <div className="rounded-xl border border-line bg-surface p-6">
          <VerificationForm certOptions={certOptions} />
          <RequestsHistoryList
            title="Verification requests"
            rows={verificationRows}
            emptyLabel={
              loadError
                ? "Your verification requests could not be loaded just now, so none are listed here."
                : "No verification requests submitted yet."
            }
          />
        </div>
      </Section>

      <Section compact id="reciprocity" title="IC&RC Reciprocity">
        <div className="rounded-xl border border-line bg-surface p-6">
          <ReciprocityForm certOptions={certOptions} />
          <RequestsHistoryList
            title="Reciprocity transfers"
            rows={reciprocityRows}
            emptyLabel={
              loadError
                ? "Your reciprocity transfers could not be loaded just now, so none are listed here."
                : "No reciprocity transfers started yet."
            }
          />
        </div>
      </Section>
    </>
  );
}
