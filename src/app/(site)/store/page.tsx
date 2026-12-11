import type { Metadata } from "next";
import { PageHero } from "@/components/page-hero";
import { Section } from "@/components/section";
import { ProductCard } from "@/components/product-card";
import { CtaButton } from "@/components/cta-button";
import { authHref } from "@/lib/portal-routing";
import { getProducts } from "@/lib/catalog";

export const metadata: Metadata = {
  title: "Fees",
  description:
    "Fee list for ABCAC services: IC&RC testing, initial certification, reciprocity, recertification, CEU endorsement, and remote proctoring. All payments are made in the Member Portal.",
};

const CATEGORY_ORDER = ["Certification", "Renewal", "Testing", "CEU Endorsement", "Service", "Provider Fee"];

export default function StorePage() {
  const products = getProducts();
  const categories = CATEGORY_ORDER.filter((c) => products.some((p) => p.category === c));

  return (
    <>
      <PageHero
        eyebrow="Fees"
        title="ABCAC Certification, Exam & Service Fees"
        intro="Testing, certification, and renewal for addiction counseling in Arizona. This page lists the fees. Nothing is paid on this website: applications, renewals, exam registration, documents, and payments are all completed in the Member Portal."
      >
        <div className="flex flex-col gap-3 sm:flex-row">
          <CtaButton href={authHref("login", "/account/payments")} size="lg" className="w-full justify-center sm:w-auto">Sign In to the Member Portal</CtaButton>
          <CtaButton href={authHref("signup", "/account/payments")} variant="outline" size="lg" className="w-full justify-center sm:w-auto">Create an Account</CtaButton>
        </div>
      </PageHero>
      {categories.map((category) => (
        <Section key={category} title={category} compact>
          <div className="grid grid-cols-1 gap-4 sm:gap-5 md:grid-cols-2 lg:grid-cols-3">
            {products
              .filter((p) => p.category === category)
              .map((p) => (
                <ProductCard key={p.slug} product={p} />
              ))}
          </div>
        </Section>
      ))}
    </>
  );
}
