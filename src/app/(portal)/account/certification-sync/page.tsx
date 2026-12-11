import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SYNC_FEE_CENTS_PER_MONTH } from "@/lib/cert-sync";
import { CertificationSyncForm } from "./certification-sync-form";

export const metadata = { title: "Certification Sync Request" };
export const dynamic = "force-dynamic";

/** "$15" today — always the fee the sync plan actually charges (src/lib/cert-sync.ts). */
const SYNC_FEE_LABEL = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: SYNC_FEE_CENTS_PER_MONTH % 100 === 0 ? 0 : 2,
}).format(SYNC_FEE_CENTS_PER_MONTH / 100);

export default async function CertificationSyncAccountPage({ searchParams }: { searchParams?: { mode?: string } }) {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const [{ data: profile }, { data: request }, { data: certifications }] = await Promise.all([
    supabase.from("profiles").select("first_name,last_name,phone").eq("id", memberId).maybeSingle(),
    supabase.from("applications").select("id,status,member_notes,signature_name").eq("member_id", memberId).eq("app_type", "cert_sync").in("status", ["draft", "submitted", "under_review"]).order("submitted_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("certifications").select("id,cert_type,cert_number,expiration_date,status").eq("member_id", memberId).eq("status", "active").order("expiration_date"),
  ]);
  const fullName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");
  // Has the fee for the open request been paid? (A paid payment form linked to
  // it: the same rule Application Status uses.) Without this the page kept
  // offering "Pay securely" after the member had paid.
  let feePaid = false;
  if (request?.id) {
    const { data: paidForms } = await supabase.from("payment_submissions").select("id")
      .eq("member_id", memberId).eq("linked_record_type", "applications").eq("linked_record_id", request.id).eq("status", "paid").limit(1);
    feePaid = (paidForms ?? []).length > 0;
  }

  return (
    <>
      <PageHero eyebrow="Certification management" title="Certification Sync Request" intro={`Choose two or more of your active credentials, and ABCAC will align their renewal dates to the latest one for ${SYNC_FEE_LABEL} per month moved.`} />
      <Section compact>
        <div className="mx-auto max-w-5xl">
          <CertificationSyncForm
            request={request ?? null}
            certifications={certifications ?? []}
            preferredMode={searchParams?.mode === "paper" ? "paper" : "digital"}
            profile={{ fullName, phone: profile?.phone ?? "" }}
            feePaid={feePaid}
          />
        </div>
      </Section>
    </>
  );
}
