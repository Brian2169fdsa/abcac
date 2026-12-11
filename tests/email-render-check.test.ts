import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as templates from "@/lib/email-templates";
import type { RenderedEmail } from "@/lib/email-templates";
import { siteConfig } from "@/lib/site-config";

// Render check: EVERY exported template in src/lib/email-templates.ts is
// rendered with representative data (every variant it has), with a hostile
// value in every free-text field, and each result is held to the same rules.
// A template exported without a fixture here fails the first test.

const SITE = "https://portal.example.org";
/** What a member could type into a name or a note. */
const EVIL = `<script>alert(1)</script> Tom & "Jerry"`;
const EVIL_ESCAPED = "&lt;script&gt;alert(1)&lt;/script&gt; Tom &amp; &quot;Jerry&quot;";

let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    VERCEL_URL: process.env.VERCEL_URL,
  };
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const REMINDER_KINDS = ["renewal_90", "renewal_60", "renewal_30", "ceu_shortfall", "doc_request", "task_due"] as const;
const EXAM_STATUSES = ["pre_registered", "processing", "on_hold", "cancelled"] as const;

/** Export name → every variant of that template. Keys must match the exports exactly. */
const FIXTURES: Record<string, () => RenderedEmail[]> = {
  paymentReceiptEmail: () => [
    templates.paymentReceiptEmail({ firstName: EVIL, productName: EVIL, amount: "$150.00" }),
    templates.paymentReceiptEmail({ firstName: EVIL, productName: EVIL, amount: "$150.00", paidBy: `Check #${EVIL}`, receivedOn: "December 1, 2026", portalPath: "/account/invoices" }),
  ],
  accountApprovedEmail: () => [templates.accountApprovedEmail({ firstName: EVIL, email: "dana@example.com" })],
  accountChangesRequestedEmail: () => [
    templates.accountChangesRequestedEmail({ firstName: EVIL, note: EVIL }),
    templates.accountChangesRequestedEmail({ firstName: EVIL }),
  ],
  nameChangeDecisionEmail: () => [
    templates.nameChangeDecisionEmail({ name: EVIL, approved: true, newName: EVIL }),
    templates.nameChangeDecisionEmail({ name: EVIL, approved: false, newName: EVIL, note: EVIL }),
  ],
  reciprocityDecisionEmail: () => [
    templates.reciprocityDecisionEmail({ name: EVIL, approved: true, outbound: true, credential: EVIL, destination: EVIL }),
    templates.reciprocityDecisionEmail({ name: EVIL, approved: true, outbound: true }),
    templates.reciprocityDecisionEmail({ name: EVIL, approved: true, outbound: false, credential: EVIL }),
    templates.reciprocityDecisionEmail({ name: EVIL, approved: false, outbound: false, credential: EVIL, note: EVIL }),
  ],
  verificationOutcomeEmail: () => [
    templates.verificationOutcomeEmail({ name: EVIL, verified: true, subject: EVIL, certNumber: EVIL, letterAttached: true }),
    templates.verificationOutcomeEmail({ name: EVIL, verified: false, subject: EVIL }),
    templates.verificationOutcomeEmail({ verified: false }),
  ],
  verificationDecisionMemberEmail: () => [
    templates.verificationDecisionMemberEmail({ firstName: EVIL, verified: true, recipientName: EVIL, note: EVIL, letterAttached: true }),
    templates.verificationDecisionMemberEmail({ firstName: EVIL, verified: false }),
  ],
  verificationReceivedEmail: () => [
    templates.verificationReceivedEmail({ requesterName: EVIL, subject: EVIL, certNumber: EVIL, organization: EVIL }),
    templates.verificationReceivedEmail({ subject: EVIL }),
  ],
  examRegistrationStatusEmail: () =>
    EXAM_STATUSES.map((status) => templates.examRegistrationStatusEmail({ firstName: EVIL, status, note: EVIL, candidateReference: EVIL })),
  renewalApprovedEmail: () => [
    templates.renewalApprovedEmail({ firstName: EVIL, credential: EVIL, certNumber: EVIL, newExpiration: "Jul 31, 2028" }),
    templates.renewalApprovedEmail({ newExpiration: "Jul 31, 2028" }),
  ],
  reminderEmail: () => [
    ...REMINDER_KINDS.map((type) => templates.reminderEmail({ type, subject: `Reminder: "${EVIL}"`, body: `Hi ${EVIL},\n\nYour ABCAC to-do "${EVIL}" is due today.` })),
    templates.reminderEmail({ type: "not_a_known_kind", subject: "Reminder", body: "Hi Sam,\n\nPlease sign in." }),
    templates.reminderEmail({ subject: "Reminder", body: "Hi Sam,\n\nPlease sign in." }),
  ],
  announcementEmail: () => [templates.announcementEmail({ subject: EVIL, message: `Line one ${EVIL}\nLine two`, categoryLabel: EVIL })],
  signerRequestEmail: () => [templates.signerRequestEmail({ signerName: EVIL, signerRole: EVIL, signPath: "/sign/application/tok_abc-123" })],
  contactReplyEmail: () => [templates.contactReplyEmail({ name: EVIL, subject: `Re: ${EVIL}`, body: EVIL })],
  staffPaymentReceivedEmail: () => [
    templates.staffPaymentReceivedEmail({ payer: EVIL, productName: EVIL, amount: "$150.00", formType: EVIL, processorReference: "pi_123", hasForm: true }),
    templates.staffPaymentReceivedEmail({ payer: EVIL, productName: EVIL, amount: "$150.00", hasForm: false }),
  ],
  staffPaymentAlertEmail: () => [templates.staffPaymentAlertEmail({ title: `Refund recorded: ${EVIL}`, detail: EVIL, adminPath: "/admin/finance/payments/p1" })],
  staffApplicationSubmittedEmail: () => [
    templates.staffApplicationSubmittedEmail({ applicationTitle: EVIL, submissionMode: "digital", adminPath: "/admin/applications/a1" }),
    templates.staffApplicationSubmittedEmail({ applicationTitle: EVIL, submissionMode: "paper", adminPath: "/admin/applications/a1" }),
  ],
  staffContactFormEmail: () => [
    templates.staffContactFormEmail({ name: EVIL, email: "visitor@example.com", phone: EVIL, message: EVIL }),
    templates.staffContactFormEmail({ name: EVIL, email: "visitor@example.com", message: EVIL }),
  ],
};

/** Every exported function that renders an email (helpers such as escapeHtml are not templates). */
const EXPORTED_TEMPLATES = Object.entries(templates)
  .filter(([name, value]) => typeof value === "function" && name.endsWith("Email"))
  .map(([name]) => name)
  .sort();

/** Routes that only redirect somewhere else: an email must link to the real page. */
const REDIRECT_ONLY = [/^\/account\/apply(\/|$)/, /^\/account\/renew(\/|$)/, /^\/portal\/[^?#]*\.html$/];

const hrefsOf = (html: string) => Array.from(html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)).map((m) => m[1] ?? m[2] ?? "");
/** Bare URLs written into a body (not only the ones in an href). */
const urlsIn = (body: string) => Array.from(body.matchAll(/https?:\/\/[^\s"'<>)]+/gi)).map((m) => m[0].replace(/[.,;:]+$/, ""));
const decode = (value: string) => value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

function checkLink(url: string, label: string) {
  expect(url, label).toMatch(/^https:\/\//);
  expect(url === SITE || url.startsWith(`${SITE}/`), `${label}: ${url} is not on the configured site`).toBe(true);
  const parsed = new URL(url);
  expect(parsed.hostname, label).not.toMatch(/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)$/);
  for (const pattern of REDIRECT_ONLY) expect(pattern.test(parsed.pathname), `${label}: ${url} is a redirect-only route`).toBe(false);
}

describe("email render check", () => {
  it("has a fixture for every exported template, and no stale fixture", () => {
    expect(EXPORTED_TEMPLATES.length).toBeGreaterThan(0);
    expect(Object.keys(FIXTURES).sort()).toEqual(EXPORTED_TEMPLATES);
  });

  describe.each(Object.keys(FIXTURES))("%s", (name) => {
    const all = () => FIXTURES[name]().map((mail, index) => ({ mail, label: `${name}[${index}]` }));

    it("renders a real subject, HTML body and text body", () => {
      for (const { mail, label } of all()) {
        for (const [part, value] of [["subject", mail.subject], ["html", mail.html], ["text", mail.text]] as const) {
          expect(typeof value, `${label} ${part}`).toBe("string");
          expect(value.trim(), `${label} ${part}`).not.toBe("");
          expect(value, `${label} ${part}`).not.toMatch(/\bundefined\b|\bnull\b|\[object Object\]|\bNaN\b/);
        }
        expect(mail.subject, label).not.toMatch(/[\r\n]/);
      }
    });

    it("links only to absolute https pages on the configured site, never a redirect-only route", () => {
      for (const { mail, label } of all()) {
        for (const raw of hrefsOf(mail.html)) {
          const href = decode(raw);
          // The one non-web link: the board's own contact address in the member footer.
          if (href === siteConfig.contact.emailHref) continue;
          checkLink(href, `${label} href`);
        }
        // Links written out as text (html or text body) follow the same rules.
        for (const url of [...urlsIn(decode(mail.html)), ...urlsIn(mail.text)]) checkLink(url, `${label} url`);
        expect(`${mail.subject}\n${mail.html}\n${mail.text}`, label).not.toMatch(/localhost|127\.0\.0\.1/i);
      }
    });

    it("repeats every link of the HTML body in the text body", () => {
      for (const { mail, label } of all()) {
        for (const raw of hrefsOf(mail.html)) {
          const href = decode(raw);
          const shown = href === siteConfig.contact.emailHref ? siteConfig.contact.email : href;
          expect(mail.text, `${label}: ${shown} missing from the text body`).toContain(shown);
        }
      }
    });

    it("HTML-escapes user-supplied values in the HTML body", () => {
      for (const { mail, label } of all()) {
        expect(mail.html, label).not.toMatch(/<script/i);
        expect(mail.html, label).not.toContain(`Tom & "Jerry"`);
        expect(mail.html, label).not.toContain("Tom & ");
        // No raw ampersand at all: every "&" in the body starts an entity.
        expect(mail.html.replace(/&(amp|lt|gt|quot|#39|mdash);/g, ""), label).not.toContain("&");
      }
      // …and the fixture really does carry the hostile value into the body, escaped.
      const withEvil = all().filter(({ mail }) => mail.text.includes(EVIL));
      for (const { mail, label } of withEvil) expect(mail.html, label).toContain(EVIL_ESCAPED);
      // Every template takes at least one free-text value, so the check above is never vacuous.
      expect(withEvil.length, `${name} renders no user-supplied value`).toBeGreaterThan(0);
    });
  });

  it("falls back to the deployment host, still https, when NEXT_PUBLIC_SITE_URL is unset", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "members.example.net";
    const mail = templates.renewalApprovedEmail({ firstName: "Dana", credential: "CADC", newExpiration: "Jul 31, 2028" });
    expect(hrefsOf(mail.html)).toContain("https://members.example.net/account/certifications");
    expect(mail.text).toContain("https://members.example.net/account/certifications");
  });
});
