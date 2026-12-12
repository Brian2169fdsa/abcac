import { describe, expect, it } from "vitest";
import {
  RECIPROCITY_REQUEST_PATH,
  applicationTypeForProduct,
  authHref,
  feeSlugsForApplication,
  getProductPortalDestination,
  paymentOptionsForApplication,
  portalGatewayHref,
  productRequiresApplication,
  productRequiresDedicatedWorkflow,
  safeInternalPath,
} from "@/lib/portal-routing";
import { TESTING_PRODUCT_BY_MODE, isTestingMode } from "@/lib/testing-requests";

describe("portal routing", () => {
  it("preserves safe internal destinations and rejects redirect attacks", () => {
    expect(safeInternalPath("/account/testing?mode=remote")).toBe("/account/testing?mode=remote");
    expect(safeInternalPath("https://evil.example")).toBe("/account");
    expect(safeInternalPath("//evil.example")).toBe("/account");
    expect(safeInternalPath("/account\\evil")).toBe("/account");
  });

  it("builds portal, login, and signup handoffs with the requested destination", () => {
    expect(portalGatewayHref("/account/forms")).toBe("/portal?next=%2Faccount%2Fforms");
    expect(authHref("login", "/account/requests")).toBe("/login?next=%2Faccount%2Frequests");
    expect(authHref("signup", "/account/testing")).toBe("/signup?next=%2Faccount%2Ftesting");
  });

  it("routes operational products to their owning portal workflow", () => {
    expect(getProductPortalDestination("initial-certification-full-application-exam-fee")).toBe("/account/certification");
    expect(getProductPortalDestination("certification-renewal-2-year-credential-renewal-fee")).toBe("/account/certification");
    expect(getProductPortalDestination("certification-sync")).toBe("/account/certification-sync");
    expect(getProductPortalDestination("icrc-reciprocity-transfer")).toBe("/account/requests#reciprocity");
    // The PR-A fee belongs to one credential, so it opens that application, not the hub.
    expect(getProductPortalDestination("peer-recovery-associate-application-fee")).toBe("/account/forms?workflow=initial%3Apra");
    expect(getProductPortalDestination("certification-certification-only-fee-already-passed-icrc-exam")).toBe("/account/certification");
    expect(getProductPortalDestination("testing-for-licensure-with-azbbhe-remote-proctored-exam")).toBe("/account/testing?mode=remote");
    expect(getProductPortalDestination("testing-for-licensure-with-azbbhe")).toBe("/account/testing?mode=in_person");
    // A testing slug that is not one of the two catalog products names no mode.
    expect(getProductPortalDestination("testing-for-licensure-something-else")).toBe("/account/testing");
    expect(getProductPortalDestination("printed-certificate-copy")).toBe("/account/payments?product=printed-certificate-copy");
  });

  it("keeps the reciprocity anchor through the gateway, sign-in and sign-up links", () => {
    expect(RECIPROCITY_REQUEST_PATH).toBe("/account/requests#reciprocity");
    expect(safeInternalPath(RECIPROCITY_REQUEST_PATH)).toBe(RECIPROCITY_REQUEST_PATH);
    for (const href of [portalGatewayHref(RECIPROCITY_REQUEST_PATH), authHref("login", RECIPROCITY_REQUEST_PATH), authHref("signup", RECIPROCITY_REQUEST_PATH)]) {
      // "#" must travel encoded, or the browser would treat it as the public page's own anchor and drop it.
      expect(href).not.toContain("#");
      const url = new URL(href, "http://portal.invalid");
      expect(url.searchParams.get("next")).toBe(RECIPROCITY_REQUEST_PATH);
      expect(new URL(url.searchParams.get("next")!, "http://portal.invalid").hash).toBe("#reciprocity");
    }
  });

  it("requires forms for certification, renewal, and CEU workshop payments", () => {
    expect(applicationTypeForProduct("initial-certification-full-application-exam-fee")).toBe("initial");
    expect(applicationTypeForProduct("certification-renewal-2-year-credential-renewal-fee")).toBe("renewal");
    expect(applicationTypeForProduct("ceu-workshop-endorsement-up-to-8-contact-hours")).toBe("ceu_workshop");
    expect(productRequiresApplication("initial-certification-full-application-exam-fee")).toBe(true);
    expect(productRequiresApplication("printed-certificate-copy")).toBe(false);
  });

  it("blocks generic payment pages for dedicated workflows", () => {
    expect(productRequiresDedicatedWorkflow("certification-sync")).toBe("/account/certification-sync");
    expect(productRequiresDedicatedWorkflow("icrc-reciprocity-transfer")).toBe("/account/requests");
    expect(productRequiresDedicatedWorkflow("testing-for-licensure-with-azbbhe-in-person-exam")).toBe("/account/testing");
  });

  it("creates application-specific payment choices", () => {
    const initial = paymentOptionsForApplication("initial", "app 1");
    expect(initial).toHaveLength(3);
    expect(initial.every((option) => option.href.includes("application=app%201"))).toBe(true);

    const renewal = paymentOptionsForApplication("renewal", "renew-1");
    expect(renewal).toEqual([
      {
        label: "Two-year credential renewal — $150.00",
        href: "/account/payments?product=certification-renewal-2-year-credential-renewal-fee&application=renew-1",
      },
    ]);
  });

  it("opens the testing form on the mode each testing-fee product stands for", () => {
    for (const mode of ["in_person", "remote"] as const) {
      const destination = getProductPortalDestination(TESTING_PRODUCT_BY_MODE[mode]);
      expect(destination).toBe(`/account/testing?mode=${mode}`);
      expect(isTestingMode(new URL(destination, "http://portal.invalid").searchParams.get("mode") ?? "")).toBe(true);
    }
  });

  it("lists an application's fee slugs directly, matching the pay links", () => {
    expect(feeSlugsForApplication("initial")).toEqual([
      "initial-certification-full-application-exam-fee",
      "initial-certification-full-application-exam-fee-remote-proctored-exam",
      "certification-certification-only-fee-already-passed-icrc-exam",
    ]);
    expect(feeSlugsForApplication("initial", "PRA")).toEqual(["peer-recovery-associate-application-fee"]);
    expect(feeSlugsForApplication("renewal")).toEqual(["certification-renewal-2-year-credential-renewal-fee"]);
    expect(feeSlugsForApplication("ceu_workshop")).toHaveLength(3);
    expect(feeSlugsForApplication("")).toEqual([]);
    expect(feeSlugsForApplication("name_change")).toEqual([]);

    // Same slugs, same order, as the `product` param of every pay link.
    for (const [appType, certType] of [["initial", null], ["initial", "PRA"], ["initial", "CAC"], ["renewal", null], ["ceu_workshop", null], ["other", null]] as const) {
      const fromLinks = paymentOptionsForApplication(appType, "app 1", certType).map((option) =>
        new URL(option.href, "http://portal.invalid").searchParams.get("product"),
      );
      expect(feeSlugsForApplication(appType, certType)).toEqual(fromLinks);
    }
  });
});
