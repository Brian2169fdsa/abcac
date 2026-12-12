import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { formatPrice, getProducts } from "@/lib/catalog";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { PortalProductPay } from "@/components/portal-product-pay";
import { buttonVariants } from "@/components/ui/button";
import { paymentsEnabled } from "@/lib/feature-flags";
import { OfflinePaymentNotice } from "@/components/account/offline-payment-notice";
import {
  applicationTypeForProduct,
  productRequiresApplication,
  productRequiresDedicatedWorkflow,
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
  const { data: profile } = await supabase
    .from("profiles")
    .select("first_name,last_name,email,phone")
    .eq("id", uid)
    .maybeSingle();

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
  const { data: linkedApplication } = requiredApplicationType && applicationId
    ? await supabase
        .from("applications")
        .select("id,app_type,cert_type,status")
        .eq("id", applicationId)
        .eq("member_id", uid)
        .maybeSingle()
    : { data: null };
  const validLinkedApplication = Boolean(
    linkedApplication &&
      linkedApplication.app_type === requiredApplicationType &&
      ["submitted", "under_review"].includes(linkedApplication.status ?? ""),
  );
  const invalidApplicationPayment =
    Boolean(highlightedProduct && requiredApplicationType) && !validLinkedApplication;
  const visibleProducts = products.filter((product) => {
    if (productRequiresDedicatedWorkflow(product.slug)) return false;
    if (!productRequiresApplication(product.slug)) return true;
    return product.slug === highlighted && validLinkedApplication;
  });
  // The fee the member came here to pay (a link from an application, the public
  // site or the certificate page) is shown on its own, first; everything else
  // moves under "Other ABCAC fees" so it does not read as a list to choose from.
  const selectedProduct = visibleProducts.find((product) => product.slug === highlighted) ?? null;
  const otherProducts = visibleProducts.filter((product) => product !== selectedProduct);
  const categories = Array.from(new Set(otherProducts.map((product) => product.category)));
  // The credential is already on the application: pre-select it at checkout
  // instead of asking again. (A recertification packet such as
  // "CAC/CADAC/AADC" covers several levels, so that one is still asked.)
  const applicationCredential =
    validLinkedApplication && linkedApplication?.cert_type && !String(linkedApplication.cert_type).includes("/")
      ? String(linkedApplication.cert_type)
      : undefined;
  // Payments off: a fee with no form behind it (a printed certificate copy, a
  // provider fee) has saved nothing yet, so say how to order it.
  const offlineOrderProduct =
    !paymentsEnabled && highlightedProduct && !requiredApplicationType && !productRequiresDedicatedWorkflow(highlightedProduct.slug)
      ? highlightedProduct
      : null;

  return (
    <>
      <PageHero
        eyebrow="Member Portal"
        title="Payments"
        intro={paymentsEnabled ? "Pay ABCAC fees securely from your account. Your details are pre-filled, every payment is attached to your member record, and receipts appear under Invoices & Receipts." : "Every ABCAC fee is attached to your member record, and receipts appear under Invoices & Receipts once staff record your payment."}
      />
      <Section compact>
        {offlineOrderProduct && (
          <div className="mb-4 rounded-xl border border-line bg-surface p-5 text-sm">
            <p className="font-bold text-ink">{offlineOrderProduct.name} — {formatPrice(offlineOrderProduct)}</p>
            <p className="mt-1 leading-relaxed text-muted">
              Nothing has been submitted for this yet. To order it now, send the check or money order described below
              for this amount with a note naming &ldquo;{offlineOrderProduct.name}&rdquo; and your full name — or{" "}
              <Link href="/account/messages" className="font-semibold text-brand">message ABCAC</Link> first if you have a question.
            </p>
          </div>
        )}
        {!paymentsEnabled && <div className="mb-8"><OfflinePaymentNotice /></div>}
        {paymentsEnabled && invalidApplicationPayment && (
          <div className="mb-8 rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950">
            <p className="font-bold">Submit the related form before paying this fee.</p>
            <p className="mt-1 leading-relaxed">
              Application and endorsement payments become available from a submitted packet so ABCAC can match the
              payment to the correct credential and documents.
            </p>
            <Link href="/account/applications" className={`${buttonVariants({ size: "sm" })} mt-4`}>
              View applications
            </Link>
          </div>
        )}
        <div className="mb-8 flex flex-wrap gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
          <span className="font-semibold text-ink">These are paid from their own pages:</span>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/testing">Exam registration</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/certification-sync">Certification sync</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/requests">IC&amp;RC reciprocity</Link>
          <Link className="font-semibold text-brand hover:text-brand-600" href="/account/invoices">Invoices &amp; receipts</Link>
        </div>

        {paymentsEnabled && <div className="space-y-10">
          {selectedProduct && (
            <div>
              <h2 className="mb-1 text-2xl">Your payment</h2>
              <p className="mb-4 text-sm text-muted">
                Check the details below, then continue to the secure card page.
                {requiredApplicationType ? " The payment is recorded against your application." : ""}
              </p>
              <PortalProductPay
                product={selectedProduct}
                prefill={prefill}
                defaultOpen
                applicationId={applicationId || undefined}
                credentialLevel={applicationCredential}
              />
            </div>
          )}
          {selectedProduct && categories.length > 0 && (
            <h2 className="border-t border-line pt-8 text-xl text-muted">Other ABCAC fees</h2>
          )}
          {categories.map((category) => (
            <div key={category}>
              <h2 className="mb-4 text-2xl">{category}</h2>
              <div className="space-y-4">
                {otherProducts.filter((product) => product.category === category).map((product) => (
                  <PortalProductPay key={product.slug} product={product} prefill={prefill} />
                ))}
              </div>
            </div>
          ))}
        </div>}

        {/* With card payment on, the mailing address is offered as an alternative.
            With it off, the notice above already carries the same instructions —
            do not repeat them in different words. */}
        <div className="mt-10 rounded-xl border border-line bg-bg p-5 text-sm text-muted">
          {paymentsEnabled ? (
            <>Prefer to pay by check or money order? Mail it payable to &ldquo;ABCAC&rdquo; at PO Box 83165, Phoenix, AZ 85071 —
            or <Link href="/contact" className="font-semibold text-brand">contact us</Link> with any billing question.</>
          ) : (
            <>Billing question? <Link href="/account/messages" className="font-semibold text-brand">Message ABCAC</Link> or <Link href="/contact" className="font-semibold text-brand">contact us</Link>.</>
          )}
          <Link href="/account/invoices" className={`${buttonVariants({ variant: "outline", size: "sm" })} ml-3`}>View payment history</Link>
        </div>
      </Section>
    </>
  );
}
