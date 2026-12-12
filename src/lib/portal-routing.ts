import { formatPrice, getProductBySlug } from "@/lib/catalog";
import { TESTING_PRODUCT_BY_MODE, type TestingMode } from "@/lib/testing-requests";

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

/** The reciprocity form on the member Requests page (its section id is `reciprocity`). */
export const RECIPROCITY_REQUEST_PATH = "/account/requests#reciprocity";

export function getProductPortalDestination(slug: string) {
  if (slug === "peer-recovery-associate-application-fee") {
    // This fee belongs to one credential only, so open that application
    // directly instead of the hub where the member would pick it again.
    return "/account/forms?workflow=initial%3Apra";
  }
  if (slug.startsWith("initial-certification") || slug.includes("certification-only")) {
    return "/account/certification";
  }
  if (slug === "certification-renewal-2-year-credential-renewal-fee") {
    return "/account/certification";
  }
  if (slug === "certification-sync") {
    return "/account/certification-sync";
  }
  if (slug === "icrc-reciprocity-transfer") {
    // The Requests page also holds name changes and verifications; the anchor
    // opens it on the reciprocity form. It survives sign-in because the whole
    // destination, anchor included, travels URL-encoded in `next`.
    return RECIPROCITY_REQUEST_PATH;
  }
  if (slug.startsWith("testing-for-licensure")) {
    // Each testing-fee product is one exam mode (TESTING_PRODUCT_BY_MODE), so
    // the pre-registration form opens on that mode, as the public testing page
    // does. An unrecognised testing slug gets the form's own default.
    const mode = (Object.keys(TESTING_PRODUCT_BY_MODE) as TestingMode[]).find((key) => TESTING_PRODUCT_BY_MODE[key] === slug);
    return mode ? `/account/testing?mode=${mode}` : "/account/testing";
  }
  if (slug.startsWith("ceu-workshop-endorsement")) {
    return "/account/forms?workflow=ceu%3Aworkshop";
  }
  return `/account/payments?product=${encodeURIComponent(slug)}`;
}

export function applicationTypeForProduct(slug: string) {
  if (slug.startsWith("initial-certification") || slug.includes("certification-only") || slug === "peer-recovery-associate-application-fee") return "initial";
  if (slug === "certification-renewal-2-year-credential-renewal-fee") return "renewal";
  if (slug.startsWith("ceu-workshop-endorsement")) return "ceu_workshop";
  return null;
}

export function productRequiresApplication(slug: string) {
  return applicationTypeForProduct(slug) !== null;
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

/**
 * The fee choices for an application, by type and credential: the one mapping
 * both the "pay" links on Application Status and checkout's allow-list read.
 */
function feeChoicesForApplication(appType: string, certType?: string | null): { prefix: string; slug: string }[] {
  if (appType === "initial" && certType === "PRA") {
    // PR-A has its own single flat application fee, not the IC&RC exam-mode
    // tiers the other initial credentials share (see PRA-Application-Manual-2.docx).
    return [{ prefix: "Application fee", slug: "peer-recovery-associate-application-fee" }];
  }
  if (appType === "initial") {
    return [
      { prefix: "Application + in-person exam", slug: "initial-certification-full-application-exam-fee" },
      { prefix: "Application + remote exam", slug: "initial-certification-full-application-exam-fee-remote-proctored-exam" },
      { prefix: "Certification only", slug: "certification-certification-only-fee-already-passed-icrc-exam" },
    ];
  }
  if (appType === "renewal") {
    return [{ prefix: "Two-year credential renewal", slug: "certification-renewal-2-year-credential-renewal-fee" }];
  }
  if (appType === "ceu_workshop") {
    return [
      { prefix: "Up to 8 contact hours", slug: "ceu-workshop-endorsement-up-to-8-contact-hours" },
      { prefix: "9–15 contact hours", slug: "ceu-workshop-endorsement-9-15-contact-hours" },
      { prefix: "More than 15 contact hours", slug: "ceu-workshop-endorsement-more-than-15-contact-hours" },
    ];
  }
  return [];
}

/** Catalog slugs of the fees an application of this type + credential may pay. */
export function feeSlugsForApplication(appType: string, certType?: string | null): string[] {
  return feeChoicesForApplication(appType, certType).map((choice) => choice.slug);
}

export function paymentOptionsForApplication(appType: string, applicationId: string, certType?: string | null): PortalPaymentOption[] {
  return feeChoicesForApplication(appType, certType).map(({ prefix, slug }) => ({
    label: priceLabel(prefix, slug),
    href: `/account/payments?product=${encodeURIComponent(slug)}&application=${encodeURIComponent(applicationId)}`,
  }));
}
