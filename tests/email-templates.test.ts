import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as templates from "@/lib/email-templates";
import {
  accountApprovedEmail,
  accountChangesRequestedEmail,
  announcementEmail,
  contactReplyEmail,
  escapeHtml,
  examRegistrationStatusEmail,
  greeting,
  htmlToText,
  nameChangeDecisionEmail,
  paymentReceiptEmail,
  reciprocityDecisionEmail,
  reminderEmail,
  renewalApprovedEmail,
  signerRequestEmail,
  staffApplicationSubmittedEmail,
  staffContactFormEmail,
  staffPaymentAlertEmail,
  staffPaymentReceivedEmail,
  verificationDecisionMemberEmail,
  verificationOutcomeEmail,
  verificationReceivedEmail,
  type RenderedEmail,
} from "@/lib/email-templates";

const SITE = "https://portal.example.org";
const EVIL = `<script>alert("x")</script> & 'Tom'`;
const EVIL_ESCAPED = "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Tom&#39;";
let savedSite: string | undefined;

beforeEach(() => {
  savedSite = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = `${SITE}/`;
});
afterEach(() => {
  if (savedSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = savedSite;
});

/** One fully-populated render of every template, with hostile values in every free-text field. */
function renderAll(): Record<string, RenderedEmail> {
  return {
    paymentReceiptOnline: paymentReceiptEmail({ firstName: EVIL, productName: EVIL, amount: "$150.00" }),
    paymentReceiptOffline: paymentReceiptEmail({ firstName: EVIL, productName: EVIL, amount: "$150.00", paidBy: `Check #${EVIL}`, receivedOn: "2026-12-01", portalPath: "/account/invoices" }),
    accountApproved: accountApprovedEmail({ firstName: EVIL, email: "dana@example.com" }),
    accountChangesRequested: accountChangesRequestedEmail({ firstName: EVIL, note: EVIL }),
    nameChangeApproved: nameChangeDecisionEmail({ name: EVIL, approved: true, newName: EVIL }),
    nameChangeDeclined: nameChangeDecisionEmail({ name: EVIL, approved: false, newName: EVIL, note: EVIL }),
    reciprocityApprovedOut: reciprocityDecisionEmail({ name: EVIL, approved: true, outbound: true, credential: EVIL, destination: EVIL }),
    reciprocityApprovedIn: reciprocityDecisionEmail({ name: EVIL, approved: true, outbound: false, credential: EVIL }),
    reciprocityDeclined: reciprocityDecisionEmail({ name: EVIL, approved: false, outbound: true, credential: EVIL, note: EVIL }),
    verificationVerified: verificationOutcomeEmail({ name: EVIL, verified: true, subject: EVIL, certNumber: EVIL, letterAttached: true }),
    verificationNotVerified: verificationOutcomeEmail({ name: EVIL, verified: false, subject: EVIL }),
    verificationDecisionMember: verificationDecisionMemberEmail({ firstName: EVIL, verified: false, recipientName: EVIL, note: EVIL, letterAttached: true }),
    verificationReceived: verificationReceivedEmail({ requesterName: EVIL, subject: EVIL, certNumber: EVIL, organization: EVIL }),
    examPreRegistered: examRegistrationStatusEmail({ firstName: EVIL, status: "pre_registered", candidateReference: EVIL }),
    examProcessing: examRegistrationStatusEmail({ firstName: EVIL, status: "processing" }),
    examOnHold: examRegistrationStatusEmail({ firstName: EVIL, status: "on_hold", note: EVIL }),
    examCancelled: examRegistrationStatusEmail({ firstName: EVIL, status: "cancelled", note: EVIL }),
    renewalApproved: renewalApprovedEmail({ firstName: EVIL, credential: EVIL, certNumber: EVIL, newExpiration: "Jul 31, 2028" }),
    reminder: reminderEmail({ type: "task_due", subject: `Reminder: "${EVIL}" is due soon`, body: `Hi Sam,\n\nYour ABCAC to-do "${EVIL}" is due today.` }),
    announcement: announcementEmail({ subject: EVIL, message: `Line one ${EVIL}\nLine two`, categoryLabel: EVIL }),
    signerRequest: signerRequestEmail({ signerName: EVIL, signerRole: EVIL, signPath: "/sign/application/tok_abc-123" }),
    contactReply: contactReplyEmail({ name: EVIL, subject: `Re: ${EVIL}`, body: EVIL }),
    staffPaymentReceived: staffPaymentReceivedEmail({ payer: EVIL, productName: EVIL, amount: "$150.00", formType: EVIL, processorReference: "pi_123", hasForm: true }),
    staffPaymentAlert: staffPaymentAlertEmail({ title: `Refund issued: ${EVIL}`, detail: EVIL, adminPath: "/admin/finance/payments/p1" }),
    staffApplicationSubmitted: staffApplicationSubmittedEmail({ applicationTitle: "Peer Recovery Associate (PR-A)", submissionMode: "digital", adminPath: "/admin/applications/a1" }),
    staffContactForm: staffContactFormEmail({ name: EVIL, email: "visitor@example.com", phone: EVIL, message: EVIL }),
  };
}

const ALL = Object.keys(renderAll());
const MEMBER_FACING = ALL.filter((key) => !key.startsWith("staff"));

describe("every template", () => {
  it("is covered by renderAll (add new templates there)", () => {
    const exported = Object.keys(templates).filter((name) => name.endsWith("Email"));
    const covered = new Set(Object.keys(renderAll()).map((key) => key.replace(/[A-Z].*$/, "").toLowerCase()));
    for (const name of exported) {
      const stem = name.replace(/^staff/, "").replace(/Email$/, "");
      expect([...covered].some((prefix) => stem.toLowerCase().startsWith(prefix) || name.toLowerCase().startsWith(prefix)), name).toBe(true);
    }
  });

  it.each(ALL)("%s renders a subject, an HTML body and a text alternative", (name) => {
    const mail = renderAll()[name];
    expect(mail.subject.trim()).not.toBe("");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).toContain("<div");
    expect(mail.text.trim()).not.toBe("");
    expect(mail.text).not.toMatch(/<\/?(p|div|a|strong|table|br)\b/i);
  });

  it.each(ALL)("%s HTML-escapes user-supplied values in the body", (name) => {
    const mail = renderAll()[name];
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain(`alert("x")`);
    expect(mail.html).not.toContain("& 'Tom'");
  });

  it.each(ALL)("%s does NOT escape the subject or the text alternative", (name) => {
    const mail = renderAll()[name];
    expect(mail.subject).not.toMatch(/&(amp|lt|gt|quot|#39);/);
    expect(mail.text).not.toMatch(/&(amp|lt|gt|quot|#39);/);
  });

  it.each(ALL)("%s has no placeholder text and no unresolved values", (name) => {
    const mail = renderAll()[name];
    for (const part of [mail.subject, mail.html, mail.text]) {
      expect(part).not.toMatch(/\bundefined\b|\bnull\b|\bNaN\b|\[object|\{\{|\$\{/);
      expect(part).not.toMatch(/lorem ipsum|\bTODO\b|\bTBD\b|placeholder/i);
    }
  });

  it.each(ALL)("%s only links to the configured site (or the board's mailto)", (name) => {
    const mail = renderAll()[name];
    const hrefs = Array.from(mail.html.matchAll(/href="([^"]*)"/g)).map((m) => m[1]);
    for (const href of hrefs) {
      expect(href === "mailto:abcac@abcac.org" || href === SITE || href.startsWith(`${SITE}/`), href).toBe(true);
      expect(href).not.toContain("//account");
    }
    expect(`${mail.html}${mail.text}`).not.toMatch(/localhost|127\.0\.0\.1|vercel\.app/);
    // Every link in the HTML is also reachable from the text alternative.
    for (const href of hrefs.filter((h) => h.startsWith(SITE))) expect(mail.text).toContain(href);
  });

  it.each(MEMBER_FACING)("%s keeps payment-processor and internal jargon away from members", (name) => {
    const mail = renderAll()[name];
    expect(`${mail.subject}\n${mail.text}`).not.toMatch(/stripe|webhook|supabase|resend|clickup|payment intent|checkout session|dedupe|\brow\b|admin console/i);
  });

  it.each(MEMBER_FACING)("%s tells the member how to reach the board", (name) => {
    const mail = renderAll()[name];
    expect(mail.text).toContain("abcac@abcac.org");
    expect(mail.text).toContain("480-980-1770");
    expect(mail.text).toContain("Arizona Board for Certification of Addiction Counselors");
  });
});

describe("escaping details", () => {
  it("escapes the body but leaves the subject as typed", () => {
    const mail = announcementEmail({ subject: `Office closed: Tom & "Jerry" <CADC>`, message: EVIL, categoryLabel: "announcements" });
    expect(mail.subject).toBe(`Office closed: Tom & "Jerry" <CADC>`);
    expect(mail.html).toContain("Office closed: Tom &amp; &quot;Jerry&quot; &lt;CADC&gt;");
    expect(mail.html).toContain(EVIL_ESCAPED);
    expect(mail.text).toContain(EVIL);
  });

  it("cannot break out of an href", () => {
    const mail = signerRequestEmail({ signerName: "Pat", signerRole: "Supervisor", signPath: `/sign/application/x" onmouseover="alert(1)` });
    expect(mail.html).not.toContain(`" onmouseover="`);
    expect(mail.html).toContain("&quot; onmouseover=&quot;");
  });

  it("refuses a link target that is not an internal path", () => {
    const mail = staffPaymentAlertEmail({ title: "Dispute opened", detail: "A dispute was opened.", adminPath: "https://evil.example/phish" });
    expect(mail.html).not.toContain("evil.example");
    expect(mail.html).toContain(`href="${SITE}"`);
  });

  it("keeps line breaks of multi-line notes in both parts", () => {
    const mail = accountChangesRequestedEmail({ firstName: "Dana", note: "Upload your ID.\nAdd your employer." });
    expect(mail.html).toContain("Upload your ID.<br/>Add your employer.");
    expect(mail.text).toContain("Note from ABCAC staff:\nUpload your ID.\nAdd your employer.");
  });

  it("escapeHtml handles nullish and non-string values", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(5)).toBe("5");
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("wording", () => {
  it("greets by first name, or neutrally when there is none", () => {
    expect(greeting("Dana")).toBe("Hi Dana,");
    expect(greeting("  ")).toBe("Hello,");
    expect(greeting(null)).toBe("Hello,");
    expect(greeting("Member")).toBe("Hello,"); // the placeholder first name used for payers without a profile
    expect(greeting("there")).toBe("Hello,");
  });

  it("offline payment receipt states what was paid, how, when and how much", () => {
    const mail = paymentReceiptEmail({ firstName: "Dana", productName: "Certification Renewal", amount: "$150.00", paidBy: "Check #1042", receivedOn: "2026-12-01", portalPath: "/account/invoices" });
    expect(mail.subject).toBe("Your ABCAC payment receipt");
    expect(mail.text).toContain("Hi Dana,");
    expect(mail.text).toContain("Item: Certification Renewal");
    expect(mail.text).toContain("Paid by: Check #1042");
    expect(mail.text).toContain("Date received: 2026-12-01");
    expect(mail.text).toContain("Amount paid: $150.00");
    expect(mail.text).toContain(`${SITE}/account/invoices`);
  });

  it("online receipt omits the offline rows and (for payers without an account) the portal link", () => {
    const mail = paymentReceiptEmail({ productName: "Verification Letter", amount: "$25.00" });
    expect(mail.text).not.toContain("Paid by");
    expect(mail.text).not.toContain("Date received");
    expect(mail.html).not.toContain(`${SITE}/account`);
  });

  it("account approved: sign-in email, no password, working sign-in and reset links", () => {
    const mail = accountApprovedEmail({ firstName: "Dana", email: "dana@example.com" });
    expect(mail.subject).toBe("Your ABCAC account is approved");
    expect(mail.text).toContain("Sign-in email: dana@example.com");
    expect(mail.text).toContain(`${SITE}/login`);
    expect(mail.text).toContain(`${SITE}/forgot`);
  });

  it("account sent back: includes the staff note only when there is one", () => {
    expect(accountChangesRequestedEmail({ firstName: "Dana", note: "Please upload your ID." }).text).toContain("Note from ABCAC staff:\nPlease upload your ID.");
    const bare = accountChangesRequestedEmail({ firstName: "Dana", note: "   " });
    expect(bare.text).not.toContain("Note from");
    expect(bare.html).not.toContain("Note from");
    expect(bare.text).toContain(`${SITE}/account/onboarding`);
  });

  it("request decisions carry the staff note when declined", () => {
    const name = nameChangeDecisionEmail({ name: "Dana", approved: false, newName: "Dana Reyes", note: "The court order is missing." });
    expect(name.subject).toBe("ABCAC name change request update");
    expect(name.text).toContain("We could not approve your request to change the legal name on your record to Dana Reyes.");
    expect(name.text).toContain("Note from ABCAC staff:\nThe court order is missing.");
    expect(nameChangeDecisionEmail({ name: "Dana", approved: true, newName: "Dana Reyes" }).subject).toBe("ABCAC name change approved");

    const out = reciprocityDecisionEmail({ name: "Dana", approved: true, outbound: true, credential: "CADC", destination: "Nevada Board" });
    expect(out.subject).toBe("ABCAC IC&RC reciprocity transfer approved");
    expect(out.text).toContain("IC&RC reciprocity transfer out of Arizona for CADC has been approved.");
    expect(out.text).toContain("We have notified Nevada Board of your transfer.");
    const declined = reciprocityDecisionEmail({ name: "Dana", approved: false, outbound: false, note: "Fee not received." });
    expect(declined.text).toContain("into Arizona");
    expect(declined.text).toContain("Note from ABCAC staff:\nFee not received.");
  });

  it("verification outcome names who was checked and only mentions the letter when attached", () => {
    const yes = verificationOutcomeEmail({ name: "HR Team", verified: true, subject: "Dana Reyes", certNumber: "AZ-1001", letterAttached: true });
    expect(yes.subject).toBe("ABCAC certification verified");
    expect(yes.text).toContain("Dana Reyes holds a valid ABCAC certification in good standing.");
    expect(yes.text).toContain("Certification number: AZ-1001");
    expect(yes.text).toContain("letter is attached");
    const no = verificationOutcomeEmail({ verified: false });
    expect(no.subject).toBe("ABCAC certification verification result");
    expect(no.text).toContain("the person named in your request");
    expect(no.text).not.toContain("attached");
  });

  it("exam pre-registration: each status reads correctly and notes appear only where relevant", () => {
    const done = examRegistrationStatusEmail({ firstName: "Jane", status: "pre_registered", candidateReference: "SMT-42", note: "internal remark" });
    expect(done.subject).toBe("ABCAC completed your IC&RC exam pre-registration");
    expect(done.text).toContain("SMT candidate reference: SMT-42");
    expect(done.text).toContain("Schroeder Measurement Technologies (SMT)");
    expect(done.text).not.toContain("internal remark");
    const hold = examRegistrationStatusEmail({ firstName: "Jane", status: "on_hold", note: "Please upload your photo ID." });
    expect(hold.text).toContain("Note from ABCAC staff:\nPlease upload your photo ID.");
    expect(examRegistrationStatusEmail({ status: "cancelled" }).subject).toBe("Your ABCAC exam registration was cancelled");
    expect(examRegistrationStatusEmail({ status: "processing" }).text).toContain(`${SITE}/account/testing`);
  });

  it("reminders link to the page where the member can act", () => {
    const body = "Hi Sam,\n\nYour CADC expires in 30 days. Renew now in your ABCAC member portal to keep your credential active.";
    const cases: [string, string][] = [
      // The Certification hub — not /account/renew, which only redirects there.
      ["renewal_30", "/account/certification"],
      ["renewal_60", "/account/certification"],
      ["renewal_90", "/account/certification"],
      ["ceu_shortfall", "/account/ceus"],
      ["doc_request", "/account/documents"],
      ["task_due", "/account"],
      ["something_new", "/account"],
    ];
    for (const [type, path] of cases) {
      const mail = reminderEmail({ type, subject: "Your CADC expires in 30 days", body });
      expect(mail.html).toContain(`href="${SITE}${path}"`);
      expect(mail.text).toContain("Hi Sam,\n\nYour CADC expires in 30 days.");
      expect(mail.text).toContain(`${SITE}/account/settings`);
      expect(mail.subject).toBe("Your CADC expires in 30 days");
    }
  });

  it("announcement explains why the member received it and where to opt out", () => {
    const mail = announcementEmail({ subject: "Office closed Friday", message: "We are closed.\nBack Monday.", categoryLabel: "ABCAC announcements" });
    expect(mail.html).toContain("We are closed.<br/>Back Monday.");
    expect(mail.text).toContain("You are receiving this because you opted in to ABCAC announcements");
    expect(mail.text).toContain(`${SITE}/account/settings`);
  });

  it("signer request links to the private signing page", () => {
    const mail = signerRequestEmail({ signerName: "Pat Lee", signerRole: "Clinical Supervisor", signPath: "/sign/application/tok_abc-123" });
    expect(mail.subject).toBe("ABCAC Clinical Supervisor form request");
    expect(mail.html).toContain(`href="${SITE}/sign/application/tok_abc-123"`);
  });

  it("staff payment alerts keep the title as the subject and link into the admin area", () => {
    const refund = staffPaymentAlertEmail({ title: "Refund issued: Certification Renewal — $150.00", detail: "Dana Reyes was refunded $150.00.", adminPath: "/admin/finance/payments/p1" });
    expect(refund.subject).toBe("Refund issued: Certification Renewal — $150.00");
    expect(refund.html).toContain(`href="${SITE}/admin/finance/payments/p1"`);
    const paid = staffPaymentReceivedEmail({ payer: "Dana Reyes", productName: "Certification Renewal", amount: "$150.00", hasForm: false, processorReference: "pi_123" });
    expect(paid.subject).toBe("Payment received: Certification Renewal — $150.00");
    expect(paid.text).toContain("no payment form was found");
    expect(paid.text).toContain("Form type: Not found");
    expect(paid.text).toContain(`${SITE}/admin/finance`);
  });

  it("renewal approved: names the credential, its number and the new expiration date", () => {
    const mail = renewalApprovedEmail({ firstName: "Dana", credential: "CADC", certNumber: "AZ-1001", newExpiration: "Jul 31, 2028" });
    expect(mail.subject).toBe("Your CADC certification has been renewed");
    expect(mail.text).toContain("Hi Dana,");
    expect(mail.text).toContain("ABCAC approved the renewal of your CADC certification.");
    expect(mail.text).toContain("Certification number: AZ-1001");
    expect(mail.text).toContain("New expiration date: Jul 31, 2028");
    expect(mail.html).toContain(`href="${SITE}/account/certifications"`);
    const bare = renewalApprovedEmail({ newExpiration: "Jul 31, 2028" });
    expect(bare.subject).toBe("Your ABCAC certification has been renewed");
    expect(bare.text).toContain("Hello,");
    expect(bare.text).not.toContain("Certification number");
  });
});

describe("links follow the one site-URL helper", () => {
  it("changes with the environment and never doubles a slash", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://members.example.net///";
    const mail = accountApprovedEmail({ firstName: "Dana", email: "dana@example.com" });
    expect(mail.html).toContain('href="https://members.example.net/login"');
    expect(mail.html).not.toContain(SITE);
    expect(mail.html).not.toContain("net//");
  });
});

describe("htmlToText (automatic alternative for html-only callers)", () => {
  it("keeps links, rows and paragraphs readable", () => {
    const html = `<div><h2>Receipt</h2><p>Hi Dana &amp; Co,</p><table><tr><td>Amount</td><td><strong>$5.00</strong></td></tr></table><p><a href="https://portal.example.org/account">Open</a><br/>Line 2</p><p><a href="mailto:abcac@abcac.org">abcac@abcac.org</a></p><style>p{}</style></div>`;
    expect(htmlToText(html)).toBe("Receipt\n\nHi Dana & Co,\n\nAmount: $5.00\n\nOpen (https://portal.example.org/account)\nLine 2\n\nabcac@abcac.org");
  });

  it("decodes entities, including numeric ones, and tolerates plain text", () => {
    expect(htmlToText("<p>Tom&#39;s &quot;CADC&quot; &mdash; &lt;ok&gt; &#x41;&nbsp;&bogus;</p>")).toBe(`Tom's "CADC" — <ok> A &bogus;`);
    expect(htmlToText("just text")).toBe("just text");
    expect(htmlToText("")).toBe("");
  });
});
