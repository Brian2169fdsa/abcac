import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { CertificationHub } from "@/components/certification-hub";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { parseCertificationPath } from "@/components/portal/certification-links";
import { getProductBySlug } from "@/lib/catalog";
import { paymentsEnabled } from "@/lib/feature-flags";
import { FORM_WORKFLOWS, getWorkflowFees } from "@/lib/form-library";
import { priceText, pricedFeeLabel } from "@/components/portal/fee-labels";

export const metadata = { title: "Certification" };
export const dynamic = "force-dynamic";

// The single Certification tab: choose Initial or Recertification, pick the
// credential, and the digital application flow opens. Everything certification
// lives behind this one entry point.
export default async function CertificationPage({ searchParams }: { searchParams?: { path?: string; credential?: string } }) {
  await requireUserId();
  // Fees come from the product catalog — the prices checkout charges — never typed in here.
  const renewalProduct = getProductBySlug("certification-renewal-2-year-credential-renewal-fee");
  const feesByWorkflow: Record<string, string[]> = {};
  for (const workflow of FORM_WORKFLOWS) {
    const fees = getWorkflowFees(workflow.key).map((fee) => pricedFeeLabel(fee.label, fee.slug));
    if (fees.length) feesByWorkflow[workflow.key] = fees;
  }
  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Certification"
        intro="Start or renew an ABCAC credential. Choose your path below — your application, signatures, documents, payment, and status all stay together in your account."
      />
      <Section compact>
        <CertificationHub
          initialPath={parseCertificationPath(searchParams?.path)}
          initialCredential={searchParams?.credential ?? null}
          renewalFee={renewalProduct ? priceText(renewalProduct.price) : null}
          feesByWorkflow={feesByWorkflow}
          onlinePaymentsOpen={paymentsEnabled}
        />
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
