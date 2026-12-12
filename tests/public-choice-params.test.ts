import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  authHref,
  ceuWorkshopDestination,
  ceuWorkshopTierForProduct,
  certificationPackageDestination,
  certificationPackageForProduct,
  getProductPortalDestination,
  portalGatewayHref,
  safeInternalPath,
  testingDestination,
  testingModeForProduct,
} from "@/lib/portal-routing";

/**
 * Public → portal choice parameters.
 *
 * A visitor picks WHICH thing they are starting on the public site (which
 * certification package, which exam mode, which CEU review tier). Those links
 * used to drop the choice, so the portal could not know what was picked. These
 * tests pin each parameter and prove it survives the whole sign-in chain:
 *
 *   public page → (middleware) /portal?next= → /login?next= or /signup?next= →
 *   the destination the visitor is pushed to after signing in.
 */

const SRC = path.join(__dirname, "..", "src");
const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");

/** What `middleware.ts` does for a signed-out visitor hitting /account/*. */
function middlewareGatewayRedirect(destination: string): string {
  const url = new URL(destination, "http://localhost");
  const requestedPath = safeInternalPath(`${url.pathname}${url.search}`);
  return `/portal?next=${encodeURIComponent(requestedPath)}`;
}

/** The `next` a page/route reads back out of one of these handoff URLs. */
function nextFrom(href: string): string {
  return safeInternalPath(new URL(href, "http://localhost").searchParams.get("next"));
}

/**
 * Walk the full signed-out journey and return where the visitor lands after
 * authenticating, for both the login and the signup branch of /portal.
 */
function landingAfterSignIn(destination: string): { viaLogin: string; viaSignup: string } {
  // 1. middleware sends a signed-out visitor to the gateway.
  const gateway = middlewareGatewayRedirect(destination);
  // 2. /portal reads ?next= and builds its two auth handoffs.
  const portalNext = nextFrom(gateway);
  const login = authHref("login", portalNext);
  const signup = authHref("signup", portalNext);
  // 3. /login and /signup read ?next= and push the visitor there.
  return { viaLogin: nextFrom(login), viaSignup: nextFrom(signup) };
}

describe("certification package parameter (item 3)", () => {
  it("names the three packages", () => {
    expect(certificationPackageDestination("in_person")).toBe("/account/certification?package=in_person");
    expect(certificationPackageDestination("remote")).toBe("/account/certification?package=remote");
    expect(certificationPackageDestination("certification_only")).toBe(
      "/account/certification?package=certification_only",
    );
  });

  it("survives /portal?next=, /login and /signup", () => {
    for (const pkg of ["in_person", "remote", "certification_only"] as const) {
      const destination = certificationPackageDestination(pkg);
      expect(middlewareGatewayRedirect(destination)).toBe(
        `/portal?next=${encodeURIComponent(destination)}`,
      );
      const { viaLogin, viaSignup } = landingAfterSignIn(destination);
      expect(viaLogin).toBe(destination);
      expect(viaSignup).toBe(destination);
      expect(viaLogin).toContain(`package=${pkg}`);
    }
  });

  it("/initial-certification sends each package button through the helper", () => {
    const page = read("app/(site)/initial-certification/page.tsx");
    expect(page).toContain('certificationPackageDestination("in_person")');
    expect(page).toContain('certificationPackageDestination("remote")');
    expect(page).toContain('certificationPackageDestination("certification_only")');
    // No package button may link to the bare, choice-less destination again.
    expect(page).not.toContain('href="/account/certification"');
  });

  it("/certification-payment tags every package option and uses the helper", () => {
    const page = read("app/(site)/certification-payment/page.tsx");
    expect(page).toContain('pkg: "in_person"');
    expect(page).toContain('pkg: "remote"');
    expect(page).toContain('pkg: "certification_only"');
    expect(page).toContain("certificationPackageDestination(pkg)");
    expect(page).not.toContain('href="/account/certification"');
  });

  it("/certification-payment no longer claims a review page that does not exist", () => {
    const page = read("app/(site)/certification-payment/page.tsx");
    expect(page).not.toContain("opens a review page");
    expect(page).not.toContain("package review page");
  });
});

describe("testing mode parameter (item 4)", () => {
  it("matches the /testing buttons", () => {
    expect(testingDestination("in_person")).toBe("/account/testing?mode=in_person");
    expect(testingDestination("remote")).toBe("/account/testing?mode=remote");
    const testingPage = read("app/(site)/testing/page.tsx");
    expect(testingPage).toContain('testingDestination("in_person")');
    expect(testingPage).toContain('testingDestination("remote")');
  });

  it("maps each store testing product to its exam mode", () => {
    expect(testingModeForProduct("testing-for-licensure-with-azbbhe")).toBe("in_person");
    expect(testingModeForProduct("testing-for-licensure-with-azbbhe-remote-proctored-exam")).toBe("remote");
    expect(testingModeForProduct("printed-certificate-copy")).toBeNull();
  });

  it("the store product pages keep the mode (was /account/testing with no mode)", () => {
    expect(getProductPortalDestination("testing-for-licensure-with-azbbhe-remote-proctored-exam")).toBe(
      "/account/testing?mode=remote",
    );
    expect(getProductPortalDestination("testing-for-licensure-with-azbbhe")).toBe(
      "/account/testing?mode=in_person",
    );
  });

  it("survives the sign-in chain the store Sign In / Create Account buttons use", () => {
    for (const slug of [
      "testing-for-licensure-with-azbbhe",
      "testing-for-licensure-with-azbbhe-remote-proctored-exam",
    ]) {
      const destination = getProductPortalDestination(slug);
      const expectedMode = testingModeForProduct(slug);
      // The store links straight to /login and /signup with ?next=.
      expect(nextFrom(authHref("login", destination))).toBe(destination);
      expect(nextFrom(authHref("signup", destination))).toBe(destination);
      // And via the portal gateway for anyone sent there.
      expect(nextFrom(portalGatewayHref(destination))).toBe(destination);
      expect(destination).toContain(`mode=${expectedMode}`);
    }
  });
});

describe("CEU workshop tier parameter (item 5)", () => {
  it("names the three tiers and keeps the workflow parameter", () => {
    expect(ceuWorkshopDestination("up_to_8")).toBe("/account/forms?workflow=ceu%3Aworkshop&tier=up_to_8");
    expect(ceuWorkshopDestination("9_to_15")).toBe("/account/forms?workflow=ceu%3Aworkshop&tier=9_to_15");
    expect(ceuWorkshopDestination("over_15")).toBe("/account/forms?workflow=ceu%3Aworkshop&tier=over_15");
    expect(ceuWorkshopDestination()).toBe("/account/forms?workflow=ceu%3Aworkshop");
  });

  it("maps each $250 / $375 / $500 tier slug to its tier value", () => {
    expect(ceuWorkshopTierForProduct("ceu-workshop-endorsement-up-to-8-contact-hours")).toBe("up_to_8");
    expect(ceuWorkshopTierForProduct("ceu-workshop-endorsement-9-15-contact-hours")).toBe("9_to_15");
    expect(ceuWorkshopTierForProduct("ceu-workshop-endorsement-more-than-15-contact-hours")).toBe("over_15");
    expect(ceuWorkshopTierForProduct("certification-sync")).toBeNull();
  });

  it("survives /portal?next=, /login and /signup with both parameters intact", () => {
    for (const tier of ["up_to_8", "9_to_15", "over_15"] as const) {
      const destination = ceuWorkshopDestination(tier);
      const { viaLogin, viaSignup } = landingAfterSignIn(destination);
      expect(viaLogin).toBe(destination);
      expect(viaSignup).toBe(destination);
      const params = new URL(viaLogin, "http://localhost").searchParams;
      expect(params.get("workflow")).toBe("ceu:workshop");
      expect(params.get("tier")).toBe(tier);
    }
  });

  it("/ceu derives each Apply With This Tier link from the tier's slug", () => {
    const page = read("app/(site)/ceu/page.tsx");
    expect(page).toContain("ceuWorkshopDestination(ceuWorkshopTierForProduct(tier.slug))");
    // The three tier buttons no longer share one tier-less link.
    expect(page).not.toContain('href="/account/forms?workflow=ceu%3Aworkshop" className="mt-6 w-full"');
  });

  it("the store CEU products carry their tier too", () => {
    expect(getProductPortalDestination("ceu-workshop-endorsement-9-15-contact-hours")).toBe(
      "/account/forms?workflow=ceu%3Aworkshop&tier=9_to_15",
    );
  });
});

describe("certification package slugs (store)", () => {
  it("maps the catalog slugs to packages", () => {
    expect(certificationPackageForProduct("initial-certification-full-application-exam-fee")).toBe("in_person");
    expect(
      certificationPackageForProduct("initial-certification-full-application-exam-fee-remote-proctored-exam"),
    ).toBe("remote");
    expect(
      certificationPackageForProduct("certification-certification-only-fee-already-passed-icrc-exam"),
    ).toBe("certification_only");
    expect(certificationPackageForProduct("certification-renewal-2-year-credential-renewal-fee")).toBeNull();
  });

  it("leaves the renewal product on the plain certification workspace", () => {
    expect(getProductPortalDestination("certification-renewal-2-year-credential-renewal-fee")).toBe(
      "/account/certification",
    );
  });
});

describe("the team-message tile reaches staff, not the AI chat (item 2)", () => {
  const widget = read("components/assistant/chat-widget.tsx");

  it("links to the contact page", () => {
    expect(widget).toContain('href="/contact"');
  });

  it("no longer opens the chat panel from that tile", () => {
    const tile = widget.slice(
      widget.indexOf("{isWebsite && ("),
      widget.indexOf("Send a message to our team."),
    );
    expect(tile).not.toContain("setOpen(true)");
    expect(tile).toContain('href="/contact"');
  });
});
