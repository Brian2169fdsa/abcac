import type { Metadata } from "next";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { CtaButton } from "@/components/cta-button";

export const metadata: Metadata = {
  title: "Board Member Application",
  description:
    "Apply to join the Arizona Board for the Certification of Addiction Counselors (ABCAC) Board of Directors. The application is completed in the ABCAC Member Portal.",
};

// The board application is completed in ONE place: the Member Portal workflow
// below, which creates a real application record staff review. This page is
// informational only. Signed-out visitors are sent through the portal sign-in
// page by the middleware and land back on the workflow afterwards.
const BOARD_WORKFLOW_HREF = "/account/forms?workflow=board%3Amember";

const WHAT_YOU_WILL_NEED = [
  "Your contact information and current job title and employer",
  "Your years in the behavioral health / addiction counseling field and the certifications you hold",
  "Why you want to join the Board, and the strengths, skills or expertise you would bring",
  "Any experience with certification, credentialing or ethics work",
  "Whether you can attend quarterly board meetings (in person or virtually) and take part in committees or special projects",
  "Your resume or CV, and any letters of reference you would like the Board to see",
];

const HOW_IT_WORKS = [
  { title: "Sign in or create an account", body: "The application lives in the ABCAC Member Portal. Creating an account is free and takes a few minutes." },
  { title: "Complete the board application", body: "Fill in the official ABCAC board member application online. You can save a draft and come back to it." },
  { title: "Submit it to ABCAC", body: "Your application goes straight to ABCAC staff, and you can follow its status from your portal account." },
];

export default function BoardApplicationPage() {
  return (
    <>
      <PageHero
        eyebrow="Get involved"
        title="ABCAC Board Member Application"
        intro="Thank you for your interest in joining the Arizona Board for the Certification of Addiction Counselors (ABCAC) Board of Directors. The application is completed in the ABCAC Member Portal."
      />
      <Section>
        <div className="mx-auto max-w-3xl space-y-8">
          <div className="rounded-2xl border border-brand/20 bg-brand/[0.05] p-6">
            <h2 className="text-2xl">Apply in the Member Portal</h2>
            <p className="mt-2 text-muted">
              Sign in to the Member Portal to complete the official ABCAC board application online. You can save a
              draft and return to it, attach your resume or CV, and follow the status of your application. If you would
              rather apply on paper, download the original form.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <CtaButton href={BOARD_WORKFLOW_HREF}>Start the Board Application in the Member Portal</CtaButton>
              <CtaButton href="/forms/library/board-member.pdf" variant="outline">Download Paper Form</CtaButton>
            </div>
          </div>

          <div>
            <h2 className="text-2xl">How it works</h2>
            <ol className="mt-4 space-y-4">
              {HOW_IT_WORKS.map((step, index) => (
                <li key={step.title} className="flex gap-4 rounded-2xl border border-line bg-surface p-5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand font-bold text-white" aria-hidden>
                    {index + 1}
                  </span>
                  <div>
                    <h3 className="text-lg font-semibold">{step.title}</h3>
                    <p className="mt-1 text-muted">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div>
            <h2 className="text-2xl">What the application asks for</h2>
            <ul className="mt-4 list-disc space-y-2 pl-6 text-muted">
              {WHAT_YOU_WILL_NEED.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-6">
            <CtaButton href={BOARD_WORKFLOW_HREF}>Start the Board Application</CtaButton>
            <CtaButton href="/contact" variant="outline">Questions? Contact ABCAC</CtaButton>
          </div>
        </div>
      </Section>
    </>
  );
}
