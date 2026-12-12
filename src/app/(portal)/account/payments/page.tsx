import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { getProducts } from "@/lib/catalog";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { PortalProductPay } from "@/components/portal-product-pay";
import { buttonVariants } from "@/components/ui/button";
import { paymentsEnabled } from "@/lib/feature-flags";
import { logAndMask } from "@/lib/member-safe-error";
import { PaymentsPausedNotice } from "@/components/payments-paused-notice";
import {
  applicationTypeForProduct,
  isPortalProductVisible,
  productRequiresHeldCertification,
  productRequiresProviderEndorsement,
} from "@/lib/portal-routing";

export const metadata = { title: "Payments" };
export const dynamic = "force-dynamic";

// All ABCAC payments happen here, inside the member portal, tied to the
// signed-in account — application fees, renewals, testing, CEU endorsement,
// and services. Workflow-specific payments (exam pre-registration, cert sync,
// reciprocity, admin invoices) start from their own pages and flow through the
// same checkout.
export default async function PortalPaymentsPage({ searchParams }: { searchParams: { product?: string; application?: string } }) {
  const uid = await requireUserId();
  const supabase = createSupabaseServerClient();
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("first_name,last_name,email,phone")
    .eq("id", uid)
    .maybeSingle();
  // Only the checkout pre-fill: a failure leaves the fields blank for the
  // member to type, which is honest, but the reason still belongs in the log.
  if (profileError) logAndMask("account/payments:profile-prefill", profileError);

  const prefill = {
    firstName: profile?.first_name,
    lastName: profile?.last_name,
    email: profile?.email,
    phone: profile?.phone,
  };

  const products = getProducts();
  const highlighted = searchParams.product ?? "";
  const applicationId = searchParams.application ?? "";
  const highlightedProduct = products.find((product) => product.slug === highlighted);
  const requiredApplicationType = highlightedProduct ? applicationTypeForProduct(highlightedProduct.slug) : null;
  const { data: linkedApplication, error: linkedApplicationError } =
    requiredApplicationType && applicationId
      ? await supabase
          .from("applications")
          .select("id,app_type,status")
          .eq("id", applicationId)
          .eq("member_id", uid)
          .maybeSingle()
      : { data: null, error: null };
  // A failed read here used to read as "that application is not valid", so the
  // page told a member who HAD submitted their packet to go and submit it
  // before paying — and withheld the fee they came to pay. Say which it is.
  if (linkedApplicationError) {
    logAndMask("account/payments:linked-application", linkedApplicationError);
  }
  const validLinkedApplication = Boolean(
    linkedApplication &&
      linkedApplication.app_type === requiredApplicationType &&
      ["submitted", "under_review"].includes(linkedApplication.status ?? ""),
  );
  const invalidApplicationPayment =
    Boolean(highlightedProduct && requiredApplicationType) && !validLinkedApplication;

  // A printed certificate copy is only orderable by a member who HAS a
  // certification to print (see productRequiresHeldCertification). The count is
  // read here, server-side, so the gate removes the product and its checkout
  // form from the page rather than hiding a link: a member with no credential
  // cannot reach the purchase by typing ?product=printed-certificate-copy.
  const { count: certificationCount, error: certificationError } = await supabase
    .from("certifications")
    .select("id", { count: "exact", head: true })
    .eq("member_id", uid);
  if (certificationError) {
    // Never show the member the database text, and never claim they hold no
    // credential on the strength of a failed read.
    logAndMask("account/payments:count-certifications", certificationError);
  }
  const holdsCertification = (certificationCount ?? 0) > 0;
  const highlightedIsHolderOnly = Boolean(
    highlightedProduct && productRequiresHeldCertification(highlightedProduct.slug),
  );
  const blockedHolderOnlyProduct = highlightedIsHolderOnly && !holdsCertification;

  // The $500/yr CEU-provider subscription is for organisations ABCAC has
  // approved as CEU providers, and nothing in the schema records who those are
  // (see productRequiresProviderEndorsement). It is therefore no longer listed
  // for everyone; a member who asked for it by name gets it with the note
  // below, so nobody subscribes to a provider credential by browsing.
  const highlightedIsProviderFee = Boolean(
    highlightedProduct && productRequiresProviderEndorsement(highlightedProduct.slug),
  );

  const visibleProducts = products.filter((product) =>
    isPortalProductVisible({
      slug: product.slug,
      highlightedSlug: highlighted,
      validLinkedApplication,
      holdsCertification,
    }),
  );
  const categories = Array.from(new Set(visibleProducts.map((product) => product.category)));

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Payments"
        intro="Pay ABCAC fees securely from your account. Your details are pre-filled, every payment is attached to your member record, and receipts appear under Invoices & Receipts."
      />
      <Section compact>
        {!paymentsEnabled && <div className="mb-8"><PaymentsPausedNotice /></div>}
        {paymentsEnabled && blockedHolderOnlyProduct && (
          <div className="mb-8 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
            <p className="font-bold">A printed certificate can only be ordered once a credential is issued.</p>
            <p className="mt-1 leading-relaxed">
              {certificationError
                ? "We could not check your certification record just now, so this fee is not available on this page. Refresh in a moment — nothing is wrong with your account — and contact ABCAC if it keeps happening."
                : "ABCAC has no certification on your record yet, so there is nothing to print and this fee is not available. Your digital certificate appears under Certificate & Wallet Card as soon as your credential is issued, and you can order a printed copy from here then."}
            </p>
            <Link href="/account/certification" className={`${buttonVariants({ size: "sm" })} mt-4`}>
              View certification status
            </Link>
          </div>
        )}
        {paymentsEnabled && invalidApplicationPayment && (
          <div className="mb-8 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
            <p className="font-bold">
              {linkedApplicationError
                ? "We could not check that application just now."
                : "Submit the related form before paying this fee."}
            </p>
            <p className="mt-1 leading-relaxed">
              {linkedApplicationError
                ? "This fee is not available on this page until we can confirm which application it belongs to. Nothing is wrong with your application — refresh in a moment, and contact ABCAC if it keeps happening."
                : "Application and endorsement payments become available from a submitted packet so ABCAC can match the payment to the correct credential and documents."}
            </p>
            <Link href="/account/applications" className={`${buttonVariants({ size: "sm" })} mt-4`}>
              View applications
            </Link>
          </div>
        )}
        {paymentsEnabled && highlightedIsProviderFee && (
          <div className="mb-8 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
            <p className="font-bold">Confirm with ABCAC before paying the annual provider fee.</p>
            <p className="mt-1 leading-relaxed">
              This yearly subscription keeps an <strong>approved CEU provider</strong> credential
              current. It is not a counselor fee, and ABCAC confirms who holds provider approval —
              contact the office first if you are not certain it applies to you.
            </p>
            <Link href="/contact" className={`${buttonVariants({ size: "sm" })} mt-4`}>
              Contact ABCAC about provider endorsement
            </Link>
          </div>
        )}
        <div className="mb-8 flex flex-wrap gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
          <span className="font-semibold text-ink">Looking for a specific workflow?</span>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/testing">Exam registration</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/certification-sync">Certification sync</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/requests">IC&amp;RC reciprocity</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/invoices">Invoices &amp; receipts</Link>
        </div>

        {paymentsEnabled && <div className="space-y-10">
          {categories.map((category) => (
            <div key={category}>
              <h2 className="mb-4 text-2xl">{category}</h2>
              <div className="space-y-4">
                {visibleProducts.filter((product) => product.category === category).map((product) => (
                  <PortalProductPay
                    key={product.slug}
                    product={product}
                    prefill={prefill}
                    defaultOpen={product.slug === highlighted}
                    applicationId={product.slug === highlighted ? applicationId : undefined}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>}

        {paymentsEnabled && !highlightedIsProviderFee && (
          <div className="mt-10 rounded-xl border border-line bg-surface p-5 text-sm text-muted">
            <span className="font-semibold text-ink">Are you an approved CEU provider?</span> The
            annual provider credential fee is not listed here, because ABCAC confirms who holds
            provider approval.{" "}
            <Link href="/contact" className="font-semibold text-brand">Contact ABCAC</Link> about
            provider endorsement and staff will tell you whether the fee is due and send you the
            payment link.
          </div>
        )}

        <div className="mt-10 rounded-xl border border-line bg-bg p-5 text-sm text-muted">
          Prefer to pay by check or money order? Mail it payable to &ldquo;ABCAC&rdquo; at PO Box 83165, Phoenix, AZ 85071 —
          or <Link href="/contact" className="font-semibold text-brand">contact us</Link> with any billing question.
          <Link href="/account/invoices" className={`${buttonVariants({ variant: "outline", size: "sm" })} ml-3`}>View payment history</Link>
        </div>
      </Section>
    </>
  );
}
