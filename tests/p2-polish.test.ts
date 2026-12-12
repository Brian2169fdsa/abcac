import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { makeClient } from "./helpers/supabase-fake";
import { EXTRA_FAQS, FAQS, faqNumberLabel } from "@/lib/faqs";
import { dedupeCategoryPrefix, getProductBySlug, getProducts } from "@/lib/catalog";
import {
  SYNC_CALCULATOR_MAX_MONTHS,
  SYNC_FEE_CENTS_PER_MONTH,
  clampSyncCalculatorMonths,
} from "@/lib/cert-sync";
import { isPacketReadyToSubmit } from "@/lib/digital-form-progress";
import {
  currentListingFilter,
  isCurrentlyValid,
  lookupByCertNumber,
  searchDirectory,
  type PublicCredential,
} from "@/lib/directory";
import { isPortalProductVisible, productRequiresHeldCertification } from "@/lib/portal-routing";
import { PRINT_PRODUCT_SLUG } from "@/lib/automation/workflows/print-request";
import { siteConfig } from "@/lib/site-config";

// ---------------------------------------------------------------------------
// The P2 polish list.
//
// Most of these are small, member-visible defects (a doubled word in a store
// title, "010" where "10" belongs, a calculator quoting a sync ABCAC cannot
// perform, engineering jargon in account settings) and three are real gates:
// a printed certificate must only be orderable by a credential holder, a paper
// packet must not claim to be ready to submit before it is uploaded, and the
// public directory must list only current credentials.
//
// Rendering is not testable here (node environment, no DOM), so UI-only items
// are pinned by asserting the component source uses the shared rule rather
// than restating it inline — the same approach as db-constraint-contract.
// ---------------------------------------------------------------------------

const ROOT = path.join(__dirname, "..");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

const CRED: PublicCredential = {
  cert_number: "AZ-CADAC-50403",
  cert_type: "CADAC",
  status: "active",
  issued_date: "2024-05-19",
  expiration_date: "2028-05-19",
  full_name: "Linda Tran",
  last_name: "Tran",
};

describe("FAQ numbering (010 → 012)", () => {
  it("pads to two digits, so ten through twelve are 10, 11, 12", () => {
    expect(faqNumberLabel(0)).toBe("01");
    expect(faqNumberLabel(8)).toBe("09");
    expect(faqNumberLabel(9)).toBe("10");
    expect(faqNumberLabel(10)).toBe("11");
    expect(faqNumberLabel(11)).toBe("12");
  });

  it("never produces a three-character label for the real FAQ page list", () => {
    // The /faq page renders FAQS + EXTRA_FAQS in one accordion — that is where
    // the broken `0${i + 1}` reached double digits.
    const all = [...FAQS, ...EXTRA_FAQS];
    expect(all.length).toBeGreaterThan(9);
    all.forEach((_, index) => {
      expect(faqNumberLabel(index)).toHaveLength(2);
      expect(faqNumberLabel(index)).not.toMatch(/^0\d\d/);
    });
  });

  it("the accordion renders the shared label instead of its own prefix", () => {
    const source = read("src/components/faq-accordion.tsx");
    expect(source).toContain("faqNumberLabel(i)");
    expect(source).not.toContain("0{i + 1}");
  });
});

describe('"Certification Certification-Only" title', () => {
  it("drops a category prefix the title already repeats", () => {
    expect(
      dedupeCategoryPrefix("Certification", "Certification Certification-Only Fee – Already Passed IC&RC Exam"),
    ).toBe("Certification-Only Fee – Already Passed IC&RC Exam");
  });

  it("leaves a title that merely starts with its category alone", () => {
    expect(dedupeCategoryPrefix("Certification", "Certification Renewal – 2-Year Credential Renewal Fee")).toBe(
      "Certification Renewal – 2-Year Credential Renewal Fee",
    );
    expect(dedupeCategoryPrefix("Testing", "Testing for Certification with ABCAC")).toBe(
      "Testing for Certification with ABCAC",
    );
    expect(dedupeCategoryPrefix("", "Certification Certification-Only Fee")).toBe(
      "Certification Certification-Only Fee",
    );
  });

  it("fixes the catalog product every surface renders, without touching its slug", () => {
    const product = getProductBySlug("certification-certification-only-fee-already-passed-icrc-exam");
    expect(product).toBeDefined();
    // The slug is the Stripe price-map key and the portal-routing key — unchanged.
    expect(product!.slug).toBe("certification-certification-only-fee-already-passed-icrc-exam");
    expect(product!.name).toBe("Certification-Only Fee – Already Passed IC&RC Exam");
    expect(product!.price).toBe(150);
  });

  it("no catalog product name repeats its own category", () => {
    getProducts().forEach((product) => {
      expect(product.name).toBe(dedupeCategoryPrefix(product.category, product.name));
    });
  });
});

describe("certification sync calculator — 24-month maximum", () => {
  it("caps at a single two-year renewal cycle", () => {
    expect(SYNC_CALCULATOR_MAX_MONTHS).toBe(24);
    expect(clampSyncCalculatorMonths(25)).toBe(24);
    expect(clampSyncCalculatorMonths(120)).toBe(24);
    expect(clampSyncCalculatorMonths(24)).toBe(24);
  });

  it("still floors at one month and survives junk input", () => {
    expect(clampSyncCalculatorMonths(1)).toBe(1);
    expect(clampSyncCalculatorMonths(0)).toBe(1);
    expect(clampSyncCalculatorMonths(-7)).toBe(1);
    expect(clampSyncCalculatorMonths(6.8)).toBe(6);
    expect(clampSyncCalculatorMonths(Number.NaN)).toBe(1);
  });

  it("does not change the fee math", () => {
    // $15 per month adjusted, on both the public estimate and the real plan.
    expect(SYNC_FEE_CENTS_PER_MONTH).toBe(1500);
    expect(read("src/components/certification-sync-calculator.tsx")).toContain("const UNIT_PRICE = 15;");
  });

  it("the calculator takes its ceiling from the shared constant", () => {
    const source = read("src/components/certification-sync-calculator.tsx");
    expect(source).toContain("clampSyncCalculatorMonths(next)");
    expect(source).toContain("max={SYNC_CALCULATOR_MAX_MONTHS}");
    expect(source).not.toContain("120");
  });
});

describe("developer text in member settings", () => {
  const source = read("src/components/notification-settings.tsx");

  it("no longer badges a toggle with what it 'gates'", () => {
    expect(source).not.toMatch(/gates \w/);
  });

  it("does not name the auth vendor to members", () => {
    expect(source).not.toContain("Supabase Auth");
    expect(source).toContain("managed by ABCAC sign-in");
  });

  it("describes where each alert is delivered instead", () => {
    // The two broadcast toggles name their channels outright.
    expect(source).toContain('badge: "Email + Messages"');
    // The two reminder toggles cannot: whether a reminder is emailed at all
    // depends on the engine's send mode and on RESEND_API_KEY, so their badge
    // is resolved on the server (reminderChannelBadge) rather than hard-coded
    // to "Email" — a member must not be badged "Email" while email is off.
    // Chunk 15 (workstream M). The channel is still named, which is what this
    // test is here to protect.
    expect(source).toContain("t.badge ?? reminderBadge");
    const policy = read("src/lib/reminder-policy.ts");
    expect(policy).toContain('return config.emailConfigured ? "Email + Messages" : "Messages";');
  });
});

describe("board application Yes/No defaults", () => {
  const source = read("src/components/board-application-form.tsx");

  it("pre-selects neither availability answer", () => {
    // Both radio groups shipped with defaultChecked on "Yes", so an applicant
    // who never read the questions still submitted two commitments.
    expect(source).not.toMatch(/type="radio"[^>]*defaultChecked/);
    expect(source).not.toMatch(/defaultChecked[^>]*type="radio"/);
  });

  it("requires an explicit answer to both questions", () => {
    expect(source).toMatch(/name="quarterlyMeetings" value="Yes"[^>]*required/);
    expect(source).toMatch(/name="quarterlyMeetings" value="No"[^>]*required/);
    expect(source).toMatch(/name="committees" value="Yes"[^>]*required/);
    expect(source).toMatch(/name="committees" value="No"[^>]*required/);
    expect(source).toContain('if (!get("quarterlyMeetings") || !get("committees"))');
    expect(source).toContain("Please answer both availability questions");
  });
});

describe("board resume link in the admin Inbox", () => {
  it("migration 063 adds the attachment index and a private bucket", () => {
    const sql = read("supabase/migrations/063_board_application_attachments.sql")
      .split("\n")
      .map((line) => line.replace(/--.*$/, ""))
      .join("\n");
    expect(sql).toContain("ALTER TABLE public.contact_messages");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS attachments JSONB");
    expect(sql).toContain("INSERT INTO storage.buckets");
    expect(sql).toContain("'board-applications'");
    // Private bucket, admin-read only: no browser session may write to it.
    expect(sql).toContain("admin_read_board_applications");
    expect(sql).toContain("public.is_admin()");
    expect(sql).not.toMatch(/FOR INSERT/i);
  });

  it("the submit route stores the files and indexes them on the row", () => {
    const source = read("src/app/api/board-application/route.ts");
    expect(source).toContain('const ATTACHMENT_BUCKET = "board-applications"');
    expect(source).toContain("storeAttachments(admin, validAttachments)");
    expect(source).toContain("attachments: storedAttachments");
    // The application itself is never lost to a storage or column failure.
    expect(source).toContain("await admin.from(\"contact_messages\").insert(row)");
  });

  it("the Inbox signs a URL per attachment and links it", () => {
    const source = read("src/app/(admin)/admin/inbox/page.tsx");
    expect(source).toContain("createSignedUrl(path, 60 * 20)");
    expect(source).toContain("parseAttachments(m.attachments)");
    expect(source).toContain("signedUrls[file.path]");
  });
});

describe("printed certificate — holders only", () => {
  it("names the one holder-only catalog product", () => {
    expect(productRequiresHeldCertification(PRINT_PRODUCT_SLUG)).toBe(true);
    expect(productRequiresHeldCertification("printed-certificate-copy")).toBe(true);
    expect(productRequiresHeldCertification("certification-sync")).toBe(false);
    expect(productRequiresHeldCertification("certification-renewal-2-year-credential-renewal-fee")).toBe(false);
  });

  it("hides the product — and so its checkout — from a member with no certification", () => {
    const visible = (holdsCertification: boolean, highlightedSlug = "") =>
      isPortalProductVisible({
        slug: PRINT_PRODUCT_SLUG,
        highlightedSlug,
        validLinkedApplication: false,
        holdsCertification,
      });
    expect(visible(true)).toBe(true);
    expect(visible(false)).toBe(false);
    // Naming the product directly (?product=printed-certificate-copy) must not
    // open it either — the gate is on the credential, not on the link used.
    expect(visible(false, PRINT_PRODUCT_SLUG)).toBe(false);
    expect(visible(true, PRINT_PRODUCT_SLUG)).toBe(true);
  });

  it("leaves the existing Payments gates intact", () => {
    const base = { highlightedSlug: "", validLinkedApplication: false, holdsCertification: true };
    // Workflow-specific products never appear in the generic list.
    expect(isPortalProductVisible({ ...base, slug: "certification-sync" })).toBe(false);
    expect(isPortalProductVisible({ ...base, slug: "testing-for-licensure-with-azbbhe" })).toBe(false);
    // Application fees need the submitted packet they belong to.
    const appFee = "initial-certification-full-application-exam-fee";
    expect(isPortalProductVisible({ ...base, slug: appFee })).toBe(false);
    expect(
      isPortalProductVisible({ ...base, slug: appFee, highlightedSlug: appFee, validLinkedApplication: true }),
    ).toBe(true);
    // An ordinary service stays buyable.
    expect(isPortalProductVisible({ ...base, slug: "icrc-reciprocity-transfer" })).toBe(false);
    expect(isPortalProductVisible({ ...base, slug: PRINT_PRODUCT_SLUG })).toBe(true);
    // CHANGED, deliberately. This line asserted the $500/yr CEU-provider
    // subscription was listed for everyone, which is the behaviour
    // docs/MEMBER-PAYMENT-PATH.md §3.1 records as a defect: the fee keeps an
    // approved CEU PROVIDER credential current and was being offered to all 288
    // members. It is no longer in the generic list; tests/member-silent-
    // failures.test.ts holds the whole rule, including that naming it by slug
    // still works so the public /ceu button is not broken.
    expect(
      isPortalProductVisible({ ...base, slug: "annual-credential-fee-approved-ceu-providers" }),
    ).toBe(false);
  });

  it("the Payments page decides server-side, from the member's own record", () => {
    const source = read("src/app/(portal)/account/payments/page.tsx");
    expect(source).toContain('.from("certifications")');
    expect(source).toContain('.eq("member_id", uid)');
    expect(source).toContain("isPortalProductVisible({");
    expect(source).toContain("blockedHolderOnlyProduct");
    // A failed read is logged and masked, never shown and never read as
    // "this member holds nothing".
    expect(source).toContain('logAndMask("account/payments:count-certifications"');
    expect(source).toContain("certificationError");
  });
});

describe('paper packet "ready to submit"', () => {
  const documents = [{ formKey: "a", annotations: [{ id: "1", page: 1, x: 0, y: 0, value: "x", type: "text" as const, author: "applicant" as const }], completed: true }];

  it("a paper packet is ready only once the completed form is uploaded", () => {
    expect(
      isPacketReadyToSubmit({ mode: "paper", documents: [], requiredFormKeys: ["a"], hasPaperUpload: false }),
    ).toBe(false);
    expect(
      isPacketReadyToSubmit({ mode: "paper", documents: [], requiredFormKeys: ["a"], hasPaperUpload: true }),
    ).toBe(true);
  });

  it("a digital packet is ready only once every required form is confirmed", () => {
    expect(
      isPacketReadyToSubmit({ mode: "digital", documents, requiredFormKeys: ["a"], hasPaperUpload: false }),
    ).toBe(true);
    expect(
      isPacketReadyToSubmit({ mode: "digital", documents, requiredFormKeys: ["a", "b"], hasPaperUpload: false }),
    ).toBe(false);
    // An uploaded file is not a substitute for the digital forms.
    expect(
      isPacketReadyToSubmit({ mode: "digital", documents: [], requiredFormKeys: ["a"], hasPaperUpload: true }),
    ).toBe(false);
  });

  it("the workspace label and Submit button use that one rule", () => {
    const source = read("src/components/digital-application-workspace.tsx");
    expect(source).toContain("isPacketReadyToSubmit({");
    expect(source).toContain('{readyToSubmit ? "Your packet is ready to submit."');
    expect(source).toContain("disabled={busy !== null || !readyToSubmit}");
    // The old label claimed every paper packet was ready.
    expect(source).not.toContain('mode === "paper" || digitalPacketComplete');
  });

  it("matches the server action's own refusal", () => {
    const action = read("src/app/(portal)/account/forms/actions.ts");
    expect(action).toContain("Upload your completed paper packet before submitting it.");
  });
});

describe("directory — only active listings", () => {
  it("filters out lapsed credentials in the query, keeping undated ones", () => {
    const clause = currentListingFilter(new Date("2026-12-12T18:00:00Z"));
    expect(clause).toBe("expiration_date.is.null,expiration_date.gte.2026-12-12");
  });

  it("searchDirectory applies the filter alongside the name/type filters", async () => {
    const c = makeClient(null, () => ({ data: [CRED] }));
    await searchDirectory(c.client, { name: "tran", certType: "CADAC" });
    const call = c.callsFor("directory_credentials", "select")[0];
    const orFilter = call.filters.find((f) => f.col === "or");
    expect(orFilter).toBeDefined();
    expect(String(orFilter!.val)).toContain("expiration_date.gte.");
    expect(String(orFilter!.val)).toContain("expiration_date.is.null");
    expect(call.filters).toContainEqual({ col: "full_name", val: "%tran%" });
  });

  it("leaves /verify's certificate-number lookup able to report a lapsed credential", async () => {
    // A verification by number must still answer "not currently valid" rather
    // than "not found" — only the browse/list is restricted to active rows.
    const c = makeClient(null, () => ({ data: CRED }));
    await lookupByCertNumber(c.client, "AZ-CADAC-50403");
    const call = c.callsFor("directory_credentials", "select")[0];
    expect(call.filters.find((f) => f.col === "or")).toBeUndefined();
  });

  it("the badge agrees with the filter on the expiration day itself", () => {
    const now = new Date("2026-06-11T23:30:00Z");
    expect(isCurrentlyValid({ ...CRED, expiration_date: "2026-06-11" }, now)).toBe(true);
    expect(isCurrentlyValid({ ...CRED, expiration_date: "2026-06-10" }, now)).toBe(false);
    expect(isCurrentlyValid({ ...CRED, expiration_date: null }, now)).toBe(true);
    expect(isCurrentlyValid({ ...CRED, status: "expired" }, now)).toBe(false);
  });
});

describe("home page member-board count", () => {
  it("has one definition of the count", () => {
    expect(siteConfig.icrcMemberBoards).toBe(57);
  });

  it("the home-page stat and the reciprocity FAQ both read it", () => {
    const home = read("src/app/(site)/page.tsx");
    expect(home).toContain("String(siteConfig.icrcMemberBoards)");
    expect(home).toContain("${siteConfig.icrcMemberBoards} other member boards");
    const faq = FAQS.find((item) => item.q === "Is ABCAC certification recognized in other states?");
    expect(faq).toBeDefined();
    expect(faq!.a).toContain(`${siteConfig.icrcMemberBoards} other member boards`);
  });

  it("no page hard-codes a member-board count of its own", () => {
    // site-config.ts holds the only literal; nothing else restates it.
    for (const file of ["src/app/(site)/page.tsx", "src/lib/faqs.ts"]) {
      const source = read(file).replace(/^\s*(\/\*\*?|\*|\/\/).*$/gm, "");
      expect(source).not.toMatch(/\b57\b/);
    }
    const config = read("src/lib/site-config.ts").replace(/^\s*(\/\*\*?|\*|\/\/).*$/gm, "");
    expect(config.match(/\b57\b/g)).toHaveLength(1);
  });
});
