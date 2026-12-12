import { requireUserId } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { OnboardingFlow, type OnboardingProfile } from "@/components/onboarding-flow";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";

export const metadata = { title: "Complete Your Registration" };
export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("first_name,last_name,phone,date_of_birth,address_line1,city,state,zip_code,account_status,account_submitted_at,account_review_notes,submitted_cert_numbers")
    .eq("id", __authUserId)
    .maybeSingle();

  // A failed read is NOT "a blank registration": it would hand an approved
  // member the onboarding form again (the redirect below cannot fire on a null
  // row) and invite them to retype details ABCAC already holds.
  const loadError = profileError
    ? logAndMask("account/onboarding:load", profileError, MEMBER_LOAD_ERROR)
    : null;

  // Approved members don't need onboarding.
  if (profile?.account_status === "approved") redirect("/account");

  return (
    <>
      <PageHero
        eyebrow="Welcome to ABCAC"
        title="Complete your registration"
        intro="Tell us about yourself and the certifications you hold. ABCAC staff will review and approve your account."
      />
      <Section compact>
        <div className="mx-auto max-w-3xl">
          {loadError && (
            <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
              {loadError} The form below is blank because your registration could not be read, not
              because ABCAC has none on file — refresh before filling it in again.
            </div>
          )}
          <OnboardingFlow profile={(profile as OnboardingProfile) ?? ({} as OnboardingProfile)} />
        </div>
      </Section>
    </>
  );
}
