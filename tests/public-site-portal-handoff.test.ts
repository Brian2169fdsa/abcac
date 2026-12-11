import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { getProducts } from "@/lib/catalog";
import { getProductPortalDestination } from "@/lib/portal-routing";
import { MENU } from "@/lib/nav";

// The public website never takes a payment. Its only job regarding money is to
// hand visitors to the member portal (/account/..., which the middleware sends
// through the /portal sign-in gateway with the destination preserved).
// These are static guards over the source so a later edit cannot quietly put a
// checkout back on a public page.

const root = path.resolve(__dirname, "..");
const siteDir = path.join(root, "src/app/(site)");
const portalDir = path.join(root, "src/app/(portal)");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : /\.(tsx?|json)$/.test(entry.name) ? [full] : [];
  });
}

function resolveAlias(spec: string): string | null {
  const base = path.join(root, "src", spec.replace(/^@\//, ""));
  for (const candidate of [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Every public page plus every component it imports, transitively. */
function publicSiteSources(): string[] {
  const seen = new Set<string>();
  const queue = walk(siteDir).filter((file) => /\.tsx?$/.test(file));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(/from\s+"(@\/components\/[^"]+)"/g)) {
      const resolved = resolveAlias(match[1]);
      if (resolved) queue.push(resolved);
    }
  }
  return [...seen];
}

function portalRouteExists(href: string) {
  const pathname = href.split(/[?#]/)[0].replace(/\/$/, "");
  return fs.existsSync(path.join(portalDir, pathname, "page.tsx"));
}

const sources = publicSiteSources();
const rel = (file: string) => path.relative(root, file);

describe("public site hands payments to the member portal", () => {
  it("covers the public pages and their components", () => {
    expect(sources.length).toBeGreaterThan(30);
    expect(sources.map(rel)).toContain("src/components/signin-to-pay.tsx");
    expect(sources.map(rel)).toContain("src/components/site-header.tsx");
  });

  it("never calls a Stripe API route or starts a checkout from a public page", () => {
    const offenders = sources.filter((file) => {
      const source = fs.readFileSync(file, "utf8");
      return /\/api\/stripe/.test(source) || /components\/(checkout-form|pay-invoice-button|portal-product-pay)"/.test(source);
    });
    expect(offenders.map(rel)).toEqual([]);
  });

  it("only the Stripe return page reads Stripe, and it never creates a session", () => {
    const stripeUsers = sources.filter((file) => /from\s+"@\/lib\/stripe"/.test(fs.readFileSync(file, "utf8")));
    expect(stripeUsers.map(rel)).toEqual(["src/app/(site)/checkout/success/page.tsx"]);
    const success = fs.readFileSync(stripeUsers[0], "utf8");
    expect(success).toContain("sessions.retrieve");
    expect(success).not.toContain("sessions.create");
  });

  it("keeps the Stripe return pages the checkout route redirects to", () => {
    expect(fs.existsSync(path.join(siteDir, "checkout/success/page.tsx"))).toBe(true);
    expect(fs.existsSync(path.join(siteDir, "checkout/cancel/page.tsx"))).toBe(true);
  });

  it("links every member-account call-to-action to a portal page that exists", () => {
    const missing: string[] = [];
    for (const file of sources) {
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/["'`](\/account(?:\/[a-z-]+)*)(?=["'`?#$])/g)) {
        if (!portalRouteExists(match[1])) missing.push(`${rel(file)} -> ${match[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("sends every catalog fee to a portal workflow that exists", () => {
    for (const product of getProducts()) {
      const destination = getProductPortalDestination(product.slug);
      expect(destination.startsWith("/account")).toBe(true);
      expect(portalRouteExists(destination), `${product.slug} -> ${destination}`).toBe(true);
    }
  });

  it("shows a Member Portal entry in the header at every width, the mobile drawer, and the footer", () => {
    const header = fs.readFileSync(path.join(root, "src/components/site-header.tsx"), "utf8");
    const portalButton = header.match(/<CtaButton href="\/account"[^>]*>\s*Member Portal/);
    expect(portalButton).not.toBeNull();
    expect(portalButton![0]).not.toMatch(/\bhidden\b/);

    const drawer = fs.readFileSync(path.join(root, "src/components/mobile-nav.tsx"), "utf8");
    expect(drawer).toMatch(/<CtaButton href="\/account"[^>]*>Member Portal/);

    const footer = fs.readFileSync(path.join(root, "src/components/site-footer.tsx"), "utf8");
    expect(footer).toContain("Open Member Portal");
    expect(footer).toContain('{ label: "Member Portal Sign In", href: "/account" }');
  });

  it("labels the fee list as fees, not a store that takes payment", () => {
    const labels = MENU.flatMap((group) => [group.label, ...group.links.map((link) => link.label)]);
    expect(labels).not.toContain("Store");
    expect(MENU.flatMap((group) => group.links).find((link) => link.href === "/store")?.label).toBe("Fees");
  });

  it("no longer ships the legacy static portal", () => {
    expect(fs.existsSync(path.join(root, "public/portal"))).toBe(false);
    // /portal itself is the Next.js sign-in gateway and must stay.
    expect(fs.existsSync(path.join(siteDir, "portal/page.tsx"))).toBe(true);
  });
});
