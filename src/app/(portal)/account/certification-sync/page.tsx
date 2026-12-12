import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { requireUserId } from "@/lib/auth/current-user";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { CertificationSyncForm } from "./certification-sync-form";

export const metadata = { title: "Certification Sync Request" };
export const dynamic = "force-dynamic";

export default async function CertificationSyncAccountPage({ searchParams }: { searchParams?: { mode?: string } }) {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const [
    { data: profile, error: profileError },
    { data: request, error: requestError },
    { data: certifications, error: certificationsError },
  ] = await Promise.all([
    supabase.from("profiles").select("first_name,last_name,phone").eq("id", memberId).maybeSingle(),
    supabase.from("applications").select("id,status,member_notes,signature_name").eq("member_id", memberId).eq("app_type", "cert_sync").in("status", ["draft", "submitted", "under_review"]).order("submitted_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("certifications").select("id,cert_type,cert_number,expiration_date,status").eq("member_id", memberId).eq("status", "active").order("expiration_date"),
  ]);
  // Two dropped errors, two wrong statements: a failed certifications read left
  // the form with nothing to choose from, which reads as "you hold no active
  // credentials to sync", and a failed applications read hid a request already
  // in ABCAC's queue and offered a blank one in its place — a duplicate the
  // member pays $15 a month for. Say so in one plain sentence instead.
  const loadError =
    certificationsError || requestError || profileError
      ? logAndMask(
          "account/certification-sync:load",
          certificationsError ?? requestError ?? profileError,
          MEMBER_LOAD_ERROR,
        )
      : null;
  const fullName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ");

  return (
    <>
      <PageHero eyebrow="Certification management" title="Certification Sync Request" intro="Choose two or more of your active credentials, and ABCAC will align their renewal dates to the latest one for $15 per month moved." />
      <Section compact>
        <div className="mx-auto max-w-5xl">
          {loadError && (
            <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
              {loadError} Your credentials and any sync request you have already sent are not
              shown below while that is true — refresh in a moment rather than filing a second
              request.
            </div>
          )}
          <CertificationSyncForm
            request={request ?? null}
            certifications={certifications ?? []}
            preferredMode={searchParams?.mode === "paper" ? "paper" : "digital"}
            profile={{ fullName, phone: profile?.phone ?? "" }}
          />
        </div>
      </Section>
    </>
  );
}
