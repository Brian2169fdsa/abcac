import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
// Every surface that starts a Stripe Checkout session from the browser must
// translate the route's error codes through one shared map.
//
// There were SIX hand-rolled copies of that map. They disagreed, and the
// disagreements were not cosmetic: `workflow_required`, `application_required`,
// `application_type_mismatch` and `application_not_payable` fell through to
// "try again" on the public product page, which is advice the route will refuse
// every time, and `already_paid` told a member whose certification sync was
// paid that checkout had failed.
//
// This test is a roster, not a style rule. It fails when a NEW pay button
// arrives with its own wording.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");
const HELPER = "@/lib/checkout-error-copy";

/**
 * Surfaces allowed to map codes themselves, each with the reason. A file leaves
 * this list by being fixed, never by being added to it to make the test pass.
 *
 * Empty, and meant to stay that way. The one entry was
 * src/components/portal-forms.tsx, held back while claude/silent-write-failures
 * rewrote its error path; that branch merged, so the exemption was stale and
 * the form now routes the reciprocity fee's failure through the shared map like
 * every other surface. `routes every pay surface's error copy through the
 * shared map` is what holds it there.
 */
const ALLOWED_WITHOUT_SHARED_MAP: Record<string, string> = {};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

const SOURCES = walk("src").map((rel) => ({ rel, text: readFileSync(path.join(ROOT, rel), "utf8") }));

/** Files that POST to a Checkout route from the browser. */
const PAY_SURFACES = SOURCES.filter(({ text }) => /fetch\("\/api\/stripe\/(invoice-)?checkout"/.test(text));

describe("checkout pay surfaces", () => {
  it("finds the pay surfaces at all", () => {
    // Guards the regex above: a rename that matched nothing would make every
    // assertion below vacuously true.
    expect(PAY_SURFACES.length).toBeGreaterThanOrEqual(6);
  });

  it("routes every pay surface's error copy through the shared map", () => {
    const offenders = PAY_SURFACES.filter(
      ({ rel, text }) => !text.includes(HELPER) && !(rel in ALLOWED_WITHOUT_SHARED_MAP),
    ).map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it("includes the reciprocity submit form, which was the allowlist's last entry", () => {
    // Named rather than left to the sweep above: the sweep would also pass if
    // portal-forms.tsx stopped POSTing to a Checkout route at all, and the
    // $150 IC&RC transfer fee is started from this form and nowhere else.
    const form = PAY_SURFACES.find(({ rel }) => rel === "src/components/portal-forms.tsx");
    expect(form, "portal-forms.tsx no longer POSTs to a Checkout route").toBeDefined();
    expect(form!.text).toContain(HELPER);
    expect(form!.text).toContain("checkoutErrorMessage(checkoutCode, RECIPROCITY_CHECKOUT_COPY)");
    // The sentence the form OWNS about the request having saved. Replacing the
    // old blanket "ABCAC will invoice you the $150 transfer fee" with the
    // shared map must not cost the member the one fact that is always true.
    expect(form!.text).toContain("Your outbound IC&RC reciprocity request was submitted");
    // And the paused-payments branch keeps its own note: there the invoice
    // promise is true, so it is not routed through the code map.
    expect(form!.text).toContain('setDone("out_invoice")');
  });

  it("keeps the allowlist honest", () => {
    // Empty today, so this loop guards the next entry rather than this one.
    for (const rel of Object.keys(ALLOWED_WITHOUT_SHARED_MAP)) {
      const surface = PAY_SURFACES.find((s) => s.rel === rel);
      expect(surface, `${rel} is allowlisted but is no longer a pay surface`).toBeDefined();
      expect(
        surface!.text.includes(HELPER),
        `${rel} now uses the shared map — remove it from the allowlist`,
      ).toBe(false);
    }
  });

  it("shows no machine code to the member, on any pay surface", () => {
    // The codes a surface may legitimately NAME (to branch on), as opposed to
    // render. Rendering is what this catches: a code inside a sentence.
    const sentences = /"[A-Z][^"]{25,}"/g;
    for (const { rel, text } of PAY_SURFACES) {
      for (const match of text.match(sentences) ?? []) {
        expect(match, `${rel} renders a machine code to the member`).not.toMatch(
          /\b[a-z]+_[a-z_]+\b/,
        );
      }
    }
  });

  it("guards the response parse on every pay surface", () => {
    // A non-JSON answer (a proxy error page, a truncated body, an edge 502)
    // makes `response.json()` throw a SyntaxError whose text names the
    // response body. Two of these surfaces showed that text to the member
    // verbatim, because their catch rendered `reason.message`. An unguarded
    // parse is the only way that text gets in, so this is where to stop it.
    const unguarded: string[] = [];
    for (const { rel, text } of PAY_SURFACES) {
      for (const match of text.matchAll(/(\w+)\.json\(\)/g)) {
        const after = text.slice(match.index! + match[0].length, match.index! + match[0].length + 40);
        if (!after.startsWith(".catch")) unguarded.push(`${rel}: ${match[0]}`);
      }
    }
    expect(unguarded).toEqual([]);
  });
});
