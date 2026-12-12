import { formatPrice, getProductBySlug } from "@/lib/catalog";
import { PRINT_PRODUCT_SLUG } from "@/lib/automation/workflows/print-request";

const DEFAULT_PORTAL_PATH = "/account";

export function safeInternalPath(value: string | null | undefined, fallback = DEFAULT_PORTAL_PATH) {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001F]/.test(value)) {
    return fallback;
  }
  return value;
}

export function portalGatewayHref(next = DEFAULT_PORTAL_PATH) {
  return `/portal?next=${encodeURIComponent(safeInternalPath(next))}`;
}

export function authHref(type: "login" | "signup", next = DEFAULT_PORTAL_PATH) {
  return `/${type}?next=${encodeURIComponent(safeInternalPath(next))}`;
}

/**
 * Choice-carrying parameters for the public → portal handoff.
 *
 * The public pages let a visitor pick WHICH thing they are starting (which
 * certification package, which exam delivery mode, which CEU review tier), but
 * the links used to drop that choice on the way to the portal, so the visitor
 * had to pick again after signing in. These helpers are the single source of
 * truth for the parameter names and values, and `safeInternalPath` keeps the
 * query string intact through `/portal?next=`, `/login?next=` and
 * `/signup?next=` (and through the middleware redirect for signed-out
 * visitors, which carries the full path + query).
 */

/** The three initial-certification packages the public pages offer. */
export type CertificationPackage = "in_person" | "remote" | "certification_only";
/** Exam delivery mode for a testing registration (matches the /testing buttons). */
export type TestingMode = "in_person" | "remote";
/** CEU workshop endorsement review tiers (matches the /ceu fee tiers). */
export type CeuWorkshopTier = "up_to_8" | "9_to_15" | "over_15";

/** Portal destination for an initial-certification package choice. */
export function certificationPackageDestination(pkg: CertificationPackage) {
  return `/account/certification?package=${pkg}`;
}

/** Portal destination for a testing registration in a given exam mode. */
export function testingDestination(mode: TestingMode) {
  return `/account/testing?mode=${mode}`;
}

/** Portal destination for the CEU workshop endorsement form, with its tier. */
export function ceuWorkshopDestination(tier?: CeuWorkshopTier | null) {
  const base = "/account/forms?workflow=ceu%3Aworkshop";
  return tier ? `${base}&tier=${tier}` : base;
}

/** Which certification package a catalog slug represents, if any. */
export function certificationPackageForProduct(slug: string): CertificationPackage | null {
  if (slug.includes("certification-only")) return "certification_only";
  if (!slug.startsWith("initial-certification")) return null;
  return slug.includes("remote") ? "remote" : "in_person";
}

/** Which exam mode a testing catalog slug represents, if any. */
export function testingModeForProduct(slug: string): TestingMode | null {
  if (!slug.startsWith("testing-for-licensure")) return null;
  return slug.includes("remote") ? "remote" : "in_person";
}

/** Which CEU workshop review tier a catalog slug represents, if any. */
export function ceuWorkshopTierForProduct(slug: string): CeuWorkshopTier | null {
  if (!slug.startsWith("ceu-workshop-endorsement")) return null;
  if (slug.includes("more-than-15")) return "over_15";
  if (slug.includes("9-15")) return "9_to_15";
  if (slug.includes("up-to-8")) return "up_to_8";
  return null;
}

export function getProductPortalDestination(slug: string) {
  const pkg = certificationPackageForProduct(slug);
  if (pkg) {
    return certificationPackageDestination(pkg);
  }
  if (slug === "certification-renewal-2-year-credential-renewal-fee") {
    return "/account/certification";
  }
  if (slug === "certification-sync") {
    return "/account/certification-sync";
  }
  if (slug === "icrc-reciprocity-transfer") {
    return "/account/requests";
  }
  const mode = testingModeForProduct(slug);
  if (mode) {
    return testingDestination(mode);
  }
  if (slug.startsWith("ceu-workshop-endorsement")) {
    return ceuWorkshopDestination(ceuWorkshopTierForProduct(slug));
  }
  return `/account/payments?product=${encodeURIComponent(slug)}`;
}

export function applicationTypeForProduct(slug: string) {
  if (slug.startsWith("initial-certification") || slug.includes("certification-only")) return "initial";
  if (slug === "certification-renewal-2-year-credential-renewal-fee") return "renewal";
  if (slug.startsWith("ceu-workshop-endorsement")) return "ceu_workshop";
  return null;
}

export function productRequiresApplication(slug: string) {
  return applicationTypeForProduct(slug) !== null;
}

/**
 * Catalog products only a credential HOLDER may buy.
 *
 * The $25 printed certificate copy is the whole list: there is nothing to
 * print for a member with no certification on record, and the print_request
 * automation (src/lib/automation/workflows/print-request.ts) escalates such an
 * order for a manual refund or hold. The purchase is therefore gated by the
 * same condition that rule uses — the member has at least one certification —
 * so the money is never taken in the first place.
 */
export function productRequiresHeldCertification(slug: string) {
  return slug === PRINT_PRODUCT_SLUG;
}

/**
 * Which catalog products the portal Payments page may show.
 *
 * Every gate the page applies lives here, so the decision is unit-testable and
 * a product is never merely hidden in the markup: a product this returns false
 * for is not rendered at all, and with it no checkout form, so the fee cannot
 * be paid from the page.
 */
export function isPortalProductVisible(input: {
  slug: string;
  /** `?product=` on the Payments page, if any. */
  highlightedSlug: string;
  /** A submitted/under-review application of the right type is linked. */
  validLinkedApplication: boolean;
  /** The signed-in member has at least one certification on record. */
  holdsCertification: boolean;
}) {
  if (productRequiresDedicatedWorkflow(input.slug)) return false;
  if (productRequiresHeldCertification(input.slug) && !input.holdsCertification) return false;
  if (!productRequiresApplication(input.slug)) return true;
  return input.slug === input.highlightedSlug && input.validLinkedApplication;
}

export function productRequiresDedicatedWorkflow(slug: string) {
  if (slug === "certification-sync") return "/account/certification-sync";
  if (slug === "icrc-reciprocity-transfer") return "/account/requests";
  if (slug.startsWith("testing-for-licensure")) return "/account/testing";
  return null;
}

export type PortalPaymentOption = { label: string; href: string };

/**
 * "<prefix> — $price" for a catalog slug, with the price read from the
 * catalog (src/data/products.json) — the same source of truth Stripe
 * checkout prices off — instead of hand-typed here where it could drift.
 * Falls back to the bare prefix if the slug isn't in the catalog.
 */
function priceLabel(prefix: string, slug: string): string {
  const product = getProductBySlug(slug);
  return product ? `${prefix} — ${formatPrice(product)}` : prefix;
}

export function paymentOptionsForApplication(appType: string, applicationId: string): PortalPaymentOption[] {
  const paymentHref = (slug: string) =>
    `/account/payments?product=${encodeURIComponent(slug)}&application=${encodeURIComponent(applicationId)}`;
  if (appType === "initial") {
    return [
      { label: priceLabel("Application + in-person exam", "initial-certification-full-application-exam-fee"), href: paymentHref("initial-certification-full-application-exam-fee") },
      { label: priceLabel("Application + remote exam", "initial-certification-full-application-exam-fee-remote-proctored-exam"), href: paymentHref("initial-certification-full-application-exam-fee-remote-proctored-exam") },
      { label: priceLabel("Certification only", "certification-certification-only-fee-already-passed-icrc-exam"), href: paymentHref("certification-certification-only-fee-already-passed-icrc-exam") },
    ];
  }
  if (appType === "renewal") {
    return [{ label: priceLabel("Two-year credential renewal", "certification-renewal-2-year-credential-renewal-fee"), href: paymentHref("certification-renewal-2-year-credential-renewal-fee") }];
  }
  if (appType === "ceu_workshop") {
    return [
      { label: priceLabel("Up to 8 contact hours", "ceu-workshop-endorsement-up-to-8-contact-hours"), href: paymentHref("ceu-workshop-endorsement-up-to-8-contact-hours") },
      { label: priceLabel("9–15 contact hours", "ceu-workshop-endorsement-9-15-contact-hours"), href: paymentHref("ceu-workshop-endorsement-9-15-contact-hours") },
      { label: priceLabel("More than 15 contact hours", "ceu-workshop-endorsement-more-than-15-contact-hours"), href: paymentHref("ceu-workshop-endorsement-more-than-15-contact-hours") },
    ];
  }
  return [];
}
