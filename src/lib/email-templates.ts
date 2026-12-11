// ABCAC — every transactional email the app sends, in one place.
//
// Each template is a pure function returning `{ subject, html, text }`:
//   • `subject` is plain text — values are inserted as typed, NEVER HTML-escaped
//     (a subject is a mail header, not markup);
//   • `html` escapes every interpolated value — nothing a member, a visitor or a
//     staff note contains can inject markup;
//   • `text` is the plain-text alternative, built from the same blocks so the
//     two can never drift apart.
// Links are always built with `siteUrl()` (src/lib/site-url.ts) — no template
// names a host. Nothing here does I/O: pass the result to `sendEmail` /
// `deliverEmail` in src/lib/email.ts.
//
// The inventory of triggers, recipients and subjects lives in
// docs/ship/email-templates.md — keep the two in step.

import { siteConfig } from "@/lib/site-config";
import { siteUrl } from "@/lib/site-url";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

// ─── Escaping + text helpers ────────────────────────────────────────────────

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape a value for an HTML text node or a double-quoted attribute. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Subjects are single-line headers: collapse whitespace, strip control characters. */
export function cleanSubject(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/**
 * Plain-text rendering of an HTML email body. Used as the automatic text
 * alternative for callers that only supply `html`.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const plain = label.replace(/<[^>]+>/g, "").trim();
      const target = href.replace(/^mailto:/i, "");
      return !plain || plain === target ? target : `${plain} (${target})`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)>\s*<(td|th)\b[^>]*>/gi, ": ")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<\/(p|div|h[1-6]|tr|li|table|ul|ol)>/gi, "\n\n")
    .replace(/<hr\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ─── Layout ─────────────────────────────────────────────────────────────────

type Part = string | { strong: string };

type Block =
  | { kind: "p"; parts: Part[]; muted?: boolean }
  | { kind: "note"; label: string; text: string }
  | { kind: "rows"; rows: [label: string, value: string][] }
  | { kind: "button"; label: string; href: string }
  | { kind: "link"; label: string; href: string }
  | { kind: "pre"; text: string };

const p = (...parts: Part[]): Block => ({ kind: "p", parts });
const muted = (...parts: Part[]): Block => ({ kind: "p", parts, muted: true });
const b = (strong: string): Part => ({ strong });
const note = (label: string, text: string): Block => ({ kind: "note", label, text });
const rows = (list: [string, string | null | undefined][]): Block => ({
  kind: "rows",
  rows: list.filter((r): r is [string, string] => typeof r[1] === "string" && r[1].trim() !== ""),
});
const button = (label: string, href: string): Block => ({ kind: "button", label, href });
const link = (label: string, href: string): Block => ({ kind: "link", label, href });
const pre = (text: string): Block => ({ kind: "pre", text });

const BRAND = "#861f24";
const MUTED = "#6b7280";

function partsHtml(parts: Part[]): string {
  return parts.map((part) => (typeof part === "string" ? escapeHtml(part) : `<strong>${escapeHtml(part.strong)}</strong>`)).join("");
}
function partsText(parts: Part[]): string {
  return parts.map((part) => (typeof part === "string" ? part : part.strong)).join("");
}
const multilineHtml = (value: string) => escapeHtml(value.trim()).replace(/\r?\n/g, "<br/>");

function blockHtml(block: Block): string {
  switch (block.kind) {
    case "p":
      return `<p${block.muted ? ` style="color:${MUTED};font-size:14px"` : ""}>${partsHtml(block.parts)}</p>`;
    case "note":
      return `<p style="background:#f3f4f6;border-left:4px solid ${BRAND};border-radius:4px;padding:12px 16px"><strong>${escapeHtml(block.label)}:</strong><br/>${multilineHtml(block.text)}</p>`;
    case "rows":
      if (!block.rows.length) return "";
      return `<table style="border-collapse:collapse;width:100%;margin:16px 0">${block.rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;color:${MUTED}">${escapeHtml(label)}</td><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:right">${escapeHtml(value)}</td></tr>`,
        )
        .join("")}</table>`;
    case "button":
      return `<p style="margin:20px 0"><a href="${escapeHtml(block.href)}" style="display:inline-block;background:${BRAND};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">${escapeHtml(block.label)}</a></p>`;
    case "link":
      return `<p><a href="${escapeHtml(block.href)}">${escapeHtml(block.label)}</a></p>`;
    case "pre":
      return `<p>${multilineHtml(block.text)}</p>`;
  }
}

function blockText(block: Block): string {
  switch (block.kind) {
    case "p":
      return partsText(block.parts);
    case "note":
      return `${block.label}:\n${block.text.trim()}`;
    case "rows":
      return block.rows.map(([label, value]) => `${label}: ${value}`).join("\n");
    case "button":
    case "link":
      return `${block.label}: ${block.href}`;
    case "pre":
      return block.text.trim();
  }
}

interface LayoutInput {
  subject: string;
  heading: string;
  /** e.g. "Hi Dana," — omitted for staff alerts. */
  greeting?: string | null;
  blocks: Block[];
  /** Member emails end with how to reach the board; staff alerts do not. */
  audience: "member" | "staff";
  /** A last muted line, e.g. why the reader is receiving an announcement. */
  footnote?: Block;
}

function render(input: LayoutInput): RenderedEmail {
  const { contact, shortName, name } = siteConfig;
  const blocks = input.blocks.filter((block) => block.kind !== "rows" || block.rows.length > 0);
  const contactHtml =
    input.audience === "member"
      ? `<p style="color:${MUTED};font-size:14px">Questions? Email <a href="${escapeHtml(contact.emailHref)}">${escapeHtml(contact.email)}</a> or call ${escapeHtml(contact.phone)}.</p>`
      : "";
  const contactText = input.audience === "member" ? `Questions? Email ${contact.email} or call ${contact.phone}.` : "";
  const signatureText =
    input.audience === "member"
      ? `${shortName} — ${name}\n${contact.addressLine}, ${contact.cityStateZip}`
      : `${shortName} staff notification — sent automatically by the member portal.`;
  const signatureHtml =
    input.audience === "member"
      ? `${escapeHtml(shortName)} &mdash; ${escapeHtml(name)}<br/>${escapeHtml(contact.addressLine)}, ${escapeHtml(contact.cityStateZip)}`
      : `${escapeHtml(shortName)} staff notification &mdash; sent automatically by the member portal.`;

  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#111111;line-height:1.5">`,
    `<h2 style="color:${BRAND}">${escapeHtml(input.heading)}</h2>`,
    input.greeting ? `<p>${escapeHtml(input.greeting)}</p>` : "",
    ...blocks.map(blockHtml),
    contactHtml,
    input.footnote ? blockHtml({ ...input.footnote, ...(input.footnote.kind === "p" ? { muted: true } : {}) } as Block) : "",
    `<p style="color:${MUTED};font-size:12px;margin-top:24px">${signatureHtml}</p>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("\n");

  const text = [
    input.heading,
    input.greeting ?? "",
    ...blocks.map(blockText),
    contactText,
    input.footnote ? blockText(input.footnote) : "",
    signatureText,
  ]
    .filter((part) => part.trim() !== "")
    .join("\n\n");

  return { subject: cleanSubject(input.subject), html, text };
}

/** "Hi Dana," — or a neutral "Hello," when we have no usable first name. */
export function greeting(firstName?: string | null): string {
  const clean = (firstName ?? "").trim();
  return clean && clean.toLowerCase() !== "member" && clean.toLowerCase() !== "there" ? `Hi ${clean},` : "Hello,";
}

const cleanNote = (value?: string | null) => (value ?? "").trim();
const ORG = siteConfig.shortName;

// ═══ MEMBER-FACING ══════════════════════════════════════════════════════════

/**
 * Payment receipt — online (card) and offline (check / cash / money order
 * recorded by staff). Never names the card processor.
 */
export function paymentReceiptEmail(input: {
  firstName?: string | null;
  productName: string;
  /** Already formatted, e.g. "$150.00". */
  amount: string;
  /** e.g. "Check #1042" — omit for online card payments. */
  paidBy?: string | null;
  /** e.g. "2026-12-01" or "December 1, 2026". */
  receivedOn?: string | null;
  /** Internal portal path where the payer can see the payment; omit for payers without an account. */
  portalPath?: string | null;
}): RenderedEmail {
  return render({
    audience: "member",
    subject: `Your ${ORG} payment receipt`,
    heading: `${ORG} payment receipt`,
    greeting: greeting(input.firstName),
    blocks: [
      p("Thank you. We received your payment for ", b(input.productName), ". Please keep this email as your receipt."),
      rows([
        ["Item", input.productName],
        ["Paid by", input.paidBy],
        ["Date received", input.receivedOn],
        ["Amount paid", input.amount],
      ]),
      ...(input.portalPath ? [button("View it in your member portal", siteUrl(input.portalPath))] : []),
    ],
  });
}

/** Staff approved a new member account. Never contains a password. */
export function accountApprovedEmail(input: { firstName?: string | null; email: string }): RenderedEmail {
  return render({
    audience: "member",
    subject: `Your ${ORG} account is approved`,
    heading: `Your ${ORG} account is approved`,
    greeting: greeting(input.firstName),
    blocks: [
      p(`Your ${siteConfig.name} member portal account has been approved. You can now sign in and use the full portal.`),
      rows([
        ["Sign-in email", input.email],
        ["Password", "The password you chose when you registered"],
      ]),
      button("Sign in to the member portal", siteUrl("/login")),
      muted("Forgot your password? Reset it here: ", siteUrl("/forgot")),
    ],
  });
}

/** Staff sent a pending registration back for changes ("rejected" in the admin UI). */
export function accountChangesRequestedEmail(input: { firstName?: string | null; note?: string | null }): RenderedEmail {
  const staffNote = cleanNote(input.note);
  return render({
    audience: "member",
    subject: `Your ${ORG} registration needs changes`,
    heading: "Your registration needs changes",
    greeting: greeting(input.firstName),
    blocks: [
      p(`We reviewed your ${ORG} member portal registration and could not approve it yet. Please update it and submit it again.`),
      ...(staffNote ? [note(`Note from ${ORG} staff`, staffNote)] : []),
      button("Sign in to update your registration", siteUrl("/account/onboarding")),
    ],
  });
}

/** Name change request decided by staff. */
export function nameChangeDecisionEmail(input: {
  name?: string | null;
  approved: boolean;
  newName: string;
  note?: string | null;
}): RenderedEmail {
  const staffNote = cleanNote(input.note);
  return render({
    audience: "member",
    subject: input.approved ? `${ORG} name change approved` : `${ORG} name change request update`,
    heading: input.approved ? "Your name change is approved" : "Update on your name change request",
    greeting: greeting(input.name),
    blocks: [
      input.approved
        ? p("Your request to change the legal name on your record to ", b(input.newName), ` has been approved. Your ${ORG} records now show the new name.`)
        : p("We could not approve your request to change the legal name on your record to ", b(input.newName), "."),
      ...(staffNote ? [note(`Note from ${ORG} staff`, staffNote)] : []),
      button("View your requests", siteUrl("/account/requests")),
    ],
  });
}

/** IC&RC reciprocity transfer request decided by staff. */
export function reciprocityDecisionEmail(input: {
  name?: string | null;
  approved: boolean;
  /** true = transferring out of Arizona to another board. */
  outbound: boolean;
  credential?: string | null;
  destination?: string | null;
  note?: string | null;
}): RenderedEmail {
  const staffNote = cleanNote(input.note);
  const credential = (input.credential ?? "").trim();
  const what = `IC&RC reciprocity transfer ${input.outbound ? "out of Arizona" : "into Arizona"}`;
  const forCredential: Part[] = credential ? [" for ", b(credential)] : [];
  const destination = (input.destination ?? "").trim();
  return render({
    audience: "member",
    subject: input.approved ? `${ORG} IC&RC reciprocity transfer approved` : `${ORG} IC&RC reciprocity transfer update`,
    heading: input.approved ? "Your reciprocity transfer is approved" : "Update on your reciprocity transfer",
    greeting: greeting(input.name),
    blocks: [
      input.approved
        ? p(`Your request for an ${what}`, ...forCredential, " has been approved.")
        : p(`We could not approve your request for an ${what}`, ...forCredential, "."),
      ...(input.approved
        ? [
            input.outbound
              ? p(destination ? `We have notified ${destination} of your transfer. That board will contact you about its next steps.` : "We will notify the receiving board of your transfer. That board will contact you about its next steps.")
              : p(`${ORG} will contact you with the next steps.`),
          ]
        : []),
      ...(staffNote ? [note(`Note from ${ORG} staff`, staffNote)] : []),
      button("View your requests", siteUrl("/account/requests")),
    ],
  });
}

/** Outcome of a certification verification — sent to whoever asked (often an employer). */
export function verificationOutcomeEmail(input: {
  name?: string | null;
  verified: boolean;
  /** The person (or certification number) that was checked. */
  subject?: string | null;
  certNumber?: string | null;
  /** Whether the PDF letter is attached to this message. */
  letterAttached?: boolean;
}): RenderedEmail {
  const who = (input.subject ?? "").trim() || (input.certNumber ?? "").trim() || "the person named in your request";
  return render({
    audience: "member",
    subject: input.verified ? `${ORG} certification verified` : `${ORG} certification verification result`,
    heading: `${ORG} certification verification`,
    greeting: greeting(input.name),
    blocks: [
      input.verified
        ? p("We can confirm that ", b(who), ` holds a valid ${ORG} certification in good standing.`)
        : p(`Based on the information provided, we were unable to verify a valid ${ORG} certification for `, b(who), "."),
      rows([["Certification number", input.certNumber]]),
      ...(input.letterAttached ? [muted("The verification letter is attached to this email for your records.")] : []),
    ],
  });
}

/** Tells the member that the verification request THEY submitted was decided. */
export function verificationDecisionMemberEmail(input: {
  firstName?: string | null;
  verified: boolean;
  recipientName?: string | null;
  note?: string | null;
  letterAttached?: boolean;
}): RenderedEmail {
  const staffNote = cleanNote(input.note);
  const recipient = (input.recipientName ?? "").trim();
  return render({
    audience: "member",
    subject: `Your ${ORG} verification request has been reviewed`,
    heading: "Your verification request has been reviewed",
    greeting: greeting(input.firstName),
    blocks: [
      p(`We reviewed your ${ORG} verification request${recipient ? ` for ${recipient}` : ""}. Result: `, b(input.verified ? "Verified" : "Not verified"), "."),
      ...(staffNote ? [note(`Note from ${ORG} staff`, staffNote)] : []),
      muted(input.letterAttached ? "The verification letter is attached. You can also download it at any time from the Requests page of your member portal." : "You can download the verification letter from the Requests page of your member portal."),
      button("View your requests", siteUrl("/account/requests")),
    ],
  });
}

/** Confirmation to a member of the public who asked us to verify a certification. */
export function verificationReceivedEmail(input: {
  requesterName?: string | null;
  subject: string;
  certNumber?: string | null;
  organization?: string | null;
}): RenderedEmail {
  return render({
    audience: "member",
    subject: `${ORG} verification request received`,
    heading: "We received your verification request",
    greeting: greeting(input.requesterName),
    blocks: [
      p(`We received your request to verify a certification with the ${siteConfig.name}. Our staff will review it and reply to this email address with the result.`),
      rows([
        ["Verifying", input.subject],
        ["Certification number", input.certNumber],
        ["Organization", input.organization],
      ]),
    ],
  });
}

export type ExamRegistrationStatus = "pre_registered" | "on_hold" | "processing" | "cancelled";

/** IC&RC exam pre-registration status change. */
export function examRegistrationStatusEmail(input: {
  firstName?: string | null;
  status: ExamRegistrationStatus;
  /** Staff note — shown for `on_hold` and `cancelled`. */
  note?: string | null;
  /** The testing company's candidate reference, when we have one. */
  candidateReference?: string | null;
}): RenderedEmail {
  const staffNote = cleanNote(input.note);
  const testingCompany = "Schroeder Measurement Technologies (SMT), the company that administers the IC&RC exam";
  const copy: Record<ExamRegistrationStatus, { subject: string; heading: string; body: string; showNote: boolean }> = {
    pre_registered: {
      subject: `${ORG} completed your IC&RC exam pre-registration`,
      heading: "Your exam pre-registration is complete",
      body: `${ORG} has pre-registered you with ${testingCompany}. Watch for an email from SMT with instructions to finish registering and schedule your exam.`,
      showNote: false,
    },
    processing: {
      subject: `Your ${ORG} exam registration is being processed`,
      heading: "We are processing your exam registration",
      body: `We received your payment and our testing staff are now pre-registering you with ${testingCompany}. We will email you again when that is done.`,
      showNote: false,
    },
    on_hold: {
      subject: `More information needed for your ${ORG} exam registration`,
      heading: "Your exam registration needs more information",
      body: `${ORG} needs more information before we can complete your exam pre-registration.`,
      showNote: true,
    },
    cancelled: {
      subject: `Your ${ORG} exam registration was cancelled`,
      heading: "Your exam registration was cancelled",
      body: `Your ${ORG} exam registration request was cancelled.`,
      showNote: true,
    },
  };
  const chosen = copy[input.status];
  return render({
    audience: "member",
    subject: chosen.subject,
    heading: chosen.heading,
    greeting: greeting(input.firstName),
    blocks: [
      p(chosen.body),
      ...(chosen.showNote && staffNote ? [note(`Note from ${ORG} staff`, staffNote)] : []),
      rows([["SMT candidate reference", input.candidateReference]]),
      button("View your exam registration", siteUrl("/account/testing")),
    ],
  });
}

/** Staff approved a renewal: the credential has a new expiration date. */
export function renewalApprovedEmail(input: {
  firstName?: string | null;
  /** Credential code, e.g. "CADC". Omitted → worded without one. */
  credential?: string | null;
  certNumber?: string | null;
  /** Already formatted for reading, e.g. "Jul 31, 2028". */
  newExpiration: string;
}): RenderedEmail {
  const credential = (input.credential ?? "").trim();
  return render({
    audience: "member",
    subject: credential ? `Your ${credential} certification has been renewed` : `Your ${ORG} certification has been renewed`,
    heading: "Your certification has been renewed",
    greeting: greeting(input.firstName),
    blocks: [
      credential
        ? p(`${ORG} approved the renewal of your `, b(credential), " certification.")
        : p(`${ORG} approved the renewal of your certification.`),
      rows([
        ["Certification number", input.certNumber],
        ["New expiration date", input.newExpiration],
      ]),
      button("View your certification", siteUrl("/account/certifications")),
    ],
  });
}

export type ReminderKind = "renewal_90" | "renewal_60" | "renewal_30" | "ceu_shortfall" | "doc_request" | "task_due";

const REMINDER_ACTION: Record<ReminderKind, { label: string; path: string }> = {
  // The Certification hub is where a renewal starts. (/account/renew only
  // redirects there — an email must never depend on a redirect-only route.)
  renewal_90: { label: "Renew your certification", path: "/account/certification" },
  renewal_60: { label: "Renew your certification", path: "/account/certification" },
  renewal_30: { label: "Renew your certification", path: "/account/certification" },
  ceu_shortfall: { label: "Log your CEU hours", path: "/account/ceus" },
  doc_request: { label: "Upload the document", path: "/account/documents" },
  task_due: { label: "Open your member portal", path: "/account" },
};

/**
 * Renewal / CEU / document / to-do reminder. `body` is the plain-text reminder
 * from src/lib/reminders.ts (it already starts with the greeting); it may hold
 * member- or staff-authored text (task titles, document types), so it is
 * escaped here.
 */
export function reminderEmail(input: { type?: ReminderKind | string | null; subject: string; body: string }): RenderedEmail {
  const action = REMINDER_ACTION[input.type as ReminderKind] ?? REMINDER_ACTION.task_due;
  const paragraphs = input.body
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
  return render({
    audience: "member",
    subject: input.subject,
    heading: input.subject,
    blocks: [
      ...paragraphs.map((part) => pre(part)),
      button(action.label, siteUrl(action.path)),
    ],
    footnote: muted("You can choose which reminders you receive in your account settings: ", siteUrl("/account/settings")),
  });
}

/** Staff announcement broadcast to members who opted in to that category. */
export function announcementEmail(input: { subject: string; message: string; categoryLabel: string }): RenderedEmail {
  return render({
    audience: "member",
    subject: input.subject,
    heading: input.subject,
    blocks: [pre(input.message), button("Open your member portal", siteUrl("/account"))],
    footnote: muted(`You are receiving this because you opted in to ${input.categoryLabel} in your ${ORG} account settings. Change your preferences: `, siteUrl("/account/settings")),
  });
}

/** Asks a supervisor / employer / reference to complete and sign part of an applicant's packet. */
export function signerRequestEmail(input: {
  signerName?: string | null;
  signerRole: string;
  /** Internal path of the private signing page, e.g. `/sign/application/<token>`. */
  signPath: string;
}): RenderedEmail {
  return render({
    audience: "member",
    subject: `${ORG} ${input.signerRole} form request`,
    heading: "You have been asked to complete a form",
    greeting: greeting(input.signerName),
    blocks: [
      p(`An applicant for certification with the ${siteConfig.name} has asked you to complete and sign part of their application as `, b(input.signerRole), "."),
      button("Open the secure form", siteUrl(input.signPath)),
      muted("This private link is meant only for you and expires after 30 days. Please do not forward it. If you were not expecting this request, you can ignore this email."),
    ],
  });
}

/** Staff (or the approved inbox automation) answering a public contact-form message. */
export function contactReplyEmail(input: { name?: string | null; subject: string; body: string }): RenderedEmail {
  return render({
    audience: "member",
    subject: input.subject,
    heading: ORG,
    greeting: greeting(input.name),
    blocks: [pre(input.body), muted("If this does not answer your question, just reply to this email.")],
  });
}

// ═══ STAFF-FACING ═══════════════════════════════════════════════════════════

/** An online payment completed. Staff may see the processor reference. */
export function staffPaymentReceivedEmail(input: {
  payer: string;
  productName: string;
  amount: string;
  formType?: string | null;
  processorReference?: string | null;
  /** Whether the payment form the payer filled in was found and linked. */
  hasForm: boolean;
}): RenderedEmail {
  return render({
    audience: "staff",
    subject: `Payment received: ${input.productName} — ${input.amount}`,
    heading: "Payment received",
    blocks: [
      p(input.hasForm ? "An online payment was completed. The payer's form is ready in the Finance dashboard." : "An online payment was completed, but no payment form was found for it. Please check the Finance dashboard."),
      rows([
        ["Payer", input.payer],
        ["Item", input.productName],
        ["Amount", input.amount],
        ["Form type", input.formType || "Not found"],
        ["Payment processor reference", input.processorReference],
      ]),
      button("Open the Finance dashboard", siteUrl("/admin/finance")),
    ],
  });
}

/** Refund, dispute (chargeback) or failed-payment alert for staff. */
export function staffPaymentAlertEmail(input: { title: string; detail: string; adminPath: string }): RenderedEmail {
  return render({
    audience: "staff",
    subject: input.title,
    heading: input.title,
    blocks: [pre(input.detail), button("Open in the Finance dashboard", siteUrl(input.adminPath))],
  });
}

/** A member submitted an application packet that staff watch by email (currently PR-A). */
export function staffApplicationSubmittedEmail(input: {
  applicationTitle: string;
  submissionMode: "digital" | "paper";
  adminPath: string;
}): RenderedEmail {
  return render({
    audience: "staff",
    subject: `New ${input.applicationTitle} application submitted`,
    heading: `New ${input.applicationTitle} application`,
    blocks: [
      p(`A ${input.submissionMode === "digital" ? "digital" : "scanned paper"} ${input.applicationTitle} application packet was submitted and is waiting for review.`),
      button("Open the application", siteUrl(input.adminPath)),
    ],
  });
}

/** Public contact form → the board's inbox. Reply-To should be the visitor. */
export function staffContactFormEmail(input: { name: string; email: string; phone?: string | null; message: string }): RenderedEmail {
  return render({
    audience: "staff",
    subject: `Website contact from ${input.name}`,
    heading: "New message from the website contact form",
    blocks: [
      rows([
        ["Name", input.name],
        ["Email", input.email],
        ["Phone", input.phone],
      ]),
      note("Message", input.message),
      button("Open the staff inbox", siteUrl("/admin/inbox")),
    ],
  });
}
