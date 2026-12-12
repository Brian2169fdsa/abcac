import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { CertificationHub } from "@/components/certification-hub";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { governingCredential } from "@/lib/ceu-compliance";
import { renewalWorkflowForCredential } from "@/lib/form-library";
import { logAndMask, MEMBER_LOAD_ERROR } from "@/lib/member-safe-error";
import { formatDate } from "@/lib/format";

export const metadata = { title: "Certification" };
export const dynamic = "force-dynamic";

// The single Certification tab: choose Initial or Recertification, pick the
// credential, and the digital application flow opens. Everything certification
// lives behind this one entry point.
//
// THE THREE MEMBER STATES. This page used to be identical for all of them: two
// cards and a credential dropdown, with nothing about the member on it. That is
// a guess the member has to make, and both wrong answers cost staff time:
//
//   * no credential yet — "Recertification" starts a renewal packet for a
//     credential they have never held, which staff can only reject;
//   * a lapsed credential (roughly 144 of the 260 live certifications, the
//     legacy roster now being invited in) — the dashboard sends them here to
//     "start a renewal", and this page then asked them to identify their own
//     packet out of five similarly-named options;
//   * an active credential — the same guess, with an expiry date they cannot
//     see from here.
//
// So the page now states what ABCAC holds for them and pre-selects the path and
// the packet. It never hides the other path: a member reinstating a lapsed CAC
// while also applying for a new CCS must still be able to pick either.
export default async function CertificationPage() {
  const memberId = await requireUserId();
  const supabase = createSupabaseServerClient();
  const { data: certData, error: certError } = await supabase
    .from("certifications")
    .select("id, cert_type, cert_number, status, expiration_date")
    .eq("member_id", memberId)
    .order("expiration_date", { ascending: false });

  // A failed read must not make a credential holder look like a new applicant:
  // say the panel is unavailable and leave the hub un-preselected.
  const loadError = certError
    ? logAndMask("account/certification:load", certError, MEMBER_LOAD_ERROR)
    : null;
  const certs = certData ?? [];
  const { credential, standing } = governingCredential(certs);
  // With no credentials read at all we cannot steer; "none" would be a lie.
  const initialPath = loadError ? null : standing === "none" ? "initial" : "renewal";
  const suggestedWorkflow = loadError ? undefined : renewalWorkflowForCredential(credential?.cert_type);

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Certification"
        intro="Start or renew an ABCAC credential. Choose your path below — your application, signatures, documents, payment, and status all stay together in your account."
      />
      <Section compact>
        {loadError ? (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-900">
            {loadError} You can still start an application or a recertification below.
          </div>
        ) : (
          <div className="mb-6 rounded-xl border border-line bg-surface p-5 shadow-sm">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
              What ABCAC holds for you
            </h2>
            {certs.length === 0 ? (
              <p className="mt-2 text-sm text-muted">
                No ABCAC credential on file yet, so <strong className="text-ink">Initial Certification</strong> is
                your path. If you believe ABCAC has certified you before, open{" "}
                <Link href="/account/messages" className="font-semibold text-brand">Messages</Link> and tell staff —
                do not start a new application.
              </p>
            ) : (
              <>
                <ul className="mt-2 space-y-1.5">
                  {certs.map((c) => (
                    <li key={c.id} className="text-sm text-ink">
                      <span className="font-semibold">{c.cert_type ?? "Credential"}</span>
                      {c.cert_number ? <span className="text-muted"> · No. {c.cert_number}</span> : null}
                      <span className="text-muted">
                        {" "}· <span className="capitalize">{c.status ?? "unknown"}</span>
                        {c.expiration_date ? ` · expires ${formatDate(c.expiration_date)}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-sm text-muted">
                  {standing === "active"
                    ? "Recertification is pre-selected below for your credential. Choose Initial Certification instead only if you are applying for a different credential."
                    : "Your credential has expired. Recertification is pre-selected below to reinstate it — you do not need to start a new initial application."}
                </p>
              </>
            )}
          </div>
        )}
        <CertificationHub initialPath={initialPath} suggestedWorkflow={suggestedWorkflow} />
        <p className="mt-8 text-sm text-muted">
          Looking for something else? <Link href="/account/testing" className="font-semibold text-brand">Exam registration</Link>,{" "}
          <Link href="/account/certification-sync" className="font-semibold text-brand">certification sync</Link>,{" "}
          <Link href="/account/ceus" className="font-semibold text-brand">CEU tracker</Link>, or{" "}
          <Link href="/account/certifications" className="font-semibold text-brand">your issued certificates</Link>.
        </p>
      </Section>
    </>
  );
}
