// ─────────────────────────────────────────────────────────────────────────────
// A FAILED READ MUST NOT TELL A SUPERVISOR THEIR INVITATION DOES NOT EXIST
//
// /sign/application/<token> is the only page in this product whose visitor has
// no account, no portal and no way to retry anything. A supervisor or employer
// gets one emailed link, and that page finds their request by the sha256 of the
// token alone. It used to read the row with `const { data: request } = await …`,
// discarding the error — and supabase-js RESOLVES a failed query, so an
// unreachable database, a timeout or a schema change all arrived as
// `data: null`, the same shape as a token matching nothing. `notFound()` fired,
// and the signer got a 404 while the member's portal went on showing the
// invitation as live.
//
// `src/lib/signer-invitation.ts` already names this page as the reason withdraw
// and re-send were rewritten (defect D11 in docs/CERT-APPLICATION-FLOW-AUDIT.md).
// The page was the last caller still dropping the error.
//
// WHY THESE ARE SOURCE-TEXT TESTS
//   The page is an async server component that builds a service-role client
//   inside itself and calls `notFound()`, which throws a framework control-flow
//   error. There is no jsdom in this suite and no injection point, so the
//   guarantee that can actually be pinned is the shape of the code: the error
//   is bound, the 404 comes AFTER the error branch, and the signer-facing
//   sentences are the ones a signer can act on. Every read goes through
//   `blankComments`, so a sentence that exists only in a comment — and this
//   file has a long one — cannot make a test pass.
//
// BOTH DIRECTIONS
//   A page that answered "we could not look" to every visitor would be just as
//   wrong: a genuinely fake or expired token must still 404 and still expire.
//   Those paths are asserted to survive.
// ─────────────────────────────────────────────────────────────────────────────

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { blankComments } from "./helpers/supabase-queries";
import {
  SIGNER_PAGE_FORM_MISSING_BODY,
  SIGNER_PAGE_FORM_MISSING_TITLE,
  SIGNER_PAGE_UNREADABLE_BODY,
  SIGNER_PAGE_UNREADABLE_TITLE,
  SIGNER_REQUEST_NOT_FOUND,
  SIGNER_REQUEST_UNREADABLE,
} from "@/lib/signer-invitation";

const PATH = "src/app/sign/application/[token]/page.tsx";
const RAW = readFileSync(PATH, "utf8");
const SRC = blankComments(RAW);
const FOLDED = SRC.replace(/\s+/g, " ");

describe("blanking works", () => {
  it("the long comment above the read is in the raw file and gone from the blanked one", () => {
    expect(RAW).toContain("A FAILED READ IS NOT A DEAD LINK");
    expect(SRC).not.toContain("A FAILED READ IS NOT A DEAD LINK");
  });
});

describe("the token lookup", () => {
  it("binds the query error instead of discarding it", () => {
    expect(FOLDED).toContain("const { data: request, error: requestError } = await admin");
  });

  it("no longer destructures data alone", () => {
    expect(FOLDED).not.toContain("const { data: request } = await admin");
  });

  it("answers a failed read before it ever reaches notFound", () => {
    const errorBranch = SRC.indexOf("if (requestError)");
    const notFoundCall = SRC.indexOf("if (!request) notFound();");
    expect(errorBranch).toBeGreaterThan(-1);
    expect(notFoundCall).toBeGreaterThan(errorBranch);
  });

  it("renders a status page for the failure rather than a 404", () => {
    const branch = SRC.slice(SRC.indexOf("if (requestError)"), SRC.indexOf("if (!request) notFound();"));
    expect(branch).toContain("SIGNER_PAGE_UNREADABLE_TITLE");
    expect(branch).toContain("SIGNER_PAGE_UNREADABLE_BODY");
    expect(branch).not.toContain("notFound()");
  });

  it("logs the provider's words to the server instead of the page", () => {
    expect(FOLDED).toContain('logAndMask("sign/application:lookup", requestError, SIGNER_PAGE_UNREADABLE_BODY)');
  });

  // The over-firing direction. A page that said "we could not look" to everyone
  // would hand a working-looking page to anyone guessing tokens.
  it("STILL 404s a token that genuinely matches nothing", () => {
    expect(SRC).toContain("if (!request) notFound();");
  });

  it("still refuses a withdrawn request and an expired link", () => {
    expect(SRC).toContain('request.status === "revoked"');
    expect(SRC).toContain("new Date(request.expires_at).getTime() < Date.now()");
  });
});

describe("a form key this build does not have", () => {
  it("is not a 404 either — the row was read, so the link is genuine", () => {
    const branch = SRC.slice(SRC.indexOf("if (!form)"), SRC.indexOf('request.status === "invited"'));
    expect(branch).toContain("SIGNER_PAGE_FORM_MISSING_TITLE");
    expect(branch).not.toContain("notFound()");
  });

  it("is logged, because it is our fault and nobody else will notice it", () => {
    expect(FOLDED).toContain('logAndMask("sign/application:form-missing"');
  });
});

describe("the invited to opened stamp", () => {
  it("binds its error and logs it, without blocking the signer", () => {
    expect(FOLDED).toContain("const { error: openedError } = await admin");
    expect(FOLDED).toContain('logAndMask("sign/application:mark-opened", openedError)');
  });

  // It must stay display-only: a failed stamp cannot stop somebody signing.
  it("does not turn a failed stamp into a refusal", () => {
    const stamp = SRC.slice(SRC.indexOf('request.status === "invited"'), SRC.indexOf('request.status === "signed"'));
    expect(stamp).not.toContain("return (");
    expect(stamp).not.toContain("notFound()");
  });
});

describe("the sentences the signer reads", () => {
  it("are written to the signer, not to the member who owns the invitation", () => {
    // The member's copy says "your application" and offers a retry they can
    // make from their portal. The signer has neither.
    expect(SIGNER_REQUEST_NOT_FOUND).toContain("your application");
    expect(SIGNER_REQUEST_UNREADABLE).toContain("re-sent");
    for (const text of [SIGNER_PAGE_UNREADABLE_BODY, SIGNER_PAGE_FORM_MISSING_BODY]) {
      expect(text).not.toContain("your application");
      expect(text).not.toContain("re-sent");
    }
  });

  it("tell the signer the link itself is fine, which is the thing they will doubt", () => {
    expect(SIGNER_PAGE_UNREADABLE_BODY).toContain("nothing wrong with your link");
    expect(SIGNER_PAGE_FORM_MISSING_BODY).toContain("link is valid");
  });

  it("carry no database words", () => {
    const all = [
      SIGNER_PAGE_UNREADABLE_TITLE,
      SIGNER_PAGE_UNREADABLE_BODY,
      SIGNER_PAGE_FORM_MISSING_TITLE,
      SIGNER_PAGE_FORM_MISSING_BODY,
    ].join(" ");
    for (const word of ["supabase", "postgres", "RLS", "constraint", "null", "query", "42501", "PGRST"]) {
      expect(all.toLowerCase()).not.toContain(word.toLowerCase());
    }
  });

  it("do not claim the invitation is gone, expired or withdrawn", () => {
    const all = (SIGNER_PAGE_UNREADABLE_BODY + " " + SIGNER_PAGE_FORM_MISSING_BODY).toLowerCase();
    for (const claim of ["expired", "withdrawn", "does not exist", "no longer"]) {
      expect(all).not.toContain(claim);
    }
  });
});
