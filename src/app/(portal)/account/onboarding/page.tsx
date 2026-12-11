import { requireUserId } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { OnboardingFlow, type OnboardingProfile } from "@/components/onboarding-flow";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { memberVisibleReviewNote } from "./review-note";

export const metadata = { title: "Complete Your Registration" };
export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const supabase = createSupabaseServerClient();
  const __authUserId = await requireUserId();
  const { data: profile } = await supabase
    .from("profiles")
    .select("first_name,last_name,phone,date_of_birth,address_line1,city,state,zip_code,account_status,account_submitted_at,account_review_notes,submitted_cert_numbers")
    .eq("id", __authUserId)
    .maybeSingle();

  // Approved members don't need onboarding.
  if (profile?.account_status === "approved") redirect("/account");

  // The staff review note is shown to the member ONLY for a rejected
  // registration, as the reason to fix and resubmit. It is rendered here, on the
  // server, and stripped from the profile passed to the client form — so for any
  // other status the note is never sent to the browser at all.
  const reviewNote = memberVisibleReviewNote(profile);
  const flowProfile = { ...((profile as OnboardingProfile | null) ?? ({} as OnboardingProfile)), account_review_notes: null };

  return (
    <>
      <PageHero
        eyebrow="Welcome to ABCAC"
        title="Complete your registration"
        intro="Tell us about yourself and the certifications you hold. ABCAC staff will review and approve your account."
      />
      <Section compact>
        <div className="mx-auto max-w-3xl">
          {reviewNote && (
            <div className="mb-6 rounded-xl border border-red-300 bg-red-50 p-5">
              <h2 className="text-base font-semibold text-red-700">Note from ABCAC</h2>
              <p className="mt-2 whitespace-pre-line text-sm text-ink">{reviewNote}</p>
            </div>
          )}
          <OnboardingFlow profile={flowProfile} />
        </div>
      </Section>
    </>
  );
}
