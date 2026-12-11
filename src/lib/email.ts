/**
 * Server-only email delivery via Resend — the ONE wrapper every sender should
 * go through.
 *
 *   • `deliverEmail(msg)` returns a discriminated result that says exactly what
 *     happened (sent / skipped because email is not configured / failed).
 *   • `sendEmail(msg)` is the boolean shorthand: `true` only when Resend
 *     accepted the message.
 *
 * Neither ever throws into the caller: email is always best-effort next to the
 * database write it announces. With RESEND_API_KEY unset both are a clean
 * no-op (no network call) — `deliverEmail` reports `reason: "not_configured"`.
 *
 * Environment (see docs/ship/email-templates.md):
 *   RESEND_API_KEY        — required to send anything.
 *   RESEND_FROM_EMAIL     — sender, either `name@domain` or `Name <name@domain>`.
 *   RESEND_REPLY_TO_EMAIL — where replies go; defaults to the board's contact
 *                           address from site-config.
 */

import { siteConfig } from "@/lib/site-config";
import { cleanSubject, htmlToText } from "@/lib/email-templates";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export interface EmailAttachment {
  filename: string;
  /** Base64-encoded file content. */
  content: string;
}

export interface EmailMessage {
  to: string | string[];
  subject: string;
  html: string;
  /** Plain-text alternative. Derived from `html` when omitted. */
  text?: string;
  /** Overrides the default reply-to (e.g. a website visitor's address). */
  replyTo?: string | null;
  attachments?: EmailAttachment[];
}

export type EmailResult =
  | { ok: true; id: string | null }
  | { ok: false; skipped: true; reason: "not_configured" | "no_recipient" }
  | { ok: false; skipped: false; reason: "provider_error" | "network_error"; status?: number; detail?: string };

/** The sender line, from the environment, always with a display name. */
export function emailFrom(): string {
  const raw = (process.env.RESEND_FROM_EMAIL ?? "").trim();
  // Unset: a no-reply mailbox on the same domain as the board's own contact
  // address (site-config) — no second domain is ever introduced here.
  const address = raw || `noreply@${siteConfig.contact.email.split("@")[1]}`;
  return address.includes("<") ? address : `${siteConfig.shortName} <${address}>`;
}

/** Where replies go unless the message overrides it. */
export function emailReplyTo(): string {
  return (process.env.RESEND_REPLY_TO_EMAIL ?? "").trim() || siteConfig.contact.email;
}

/** True when a Resend key is present — lets a caller word its UI honestly. */
export function isEmailConfigured(): boolean {
  return Boolean((process.env.RESEND_API_KEY ?? "").trim());
}

function recipients(to: string | string[] | null | undefined): string[] {
  const list = Array.isArray(to) ? to : [to];
  const seen = new Set<string>();
  for (const entry of list) {
    const address = typeof entry === "string" ? entry.trim() : "";
    if (EMAIL_SHAPE.test(address)) seen.add(address);
  }
  return Array.from(seen);
}

export async function deliverEmail(message: EmailMessage): Promise<EmailResult> {
  try {
    const apiKey = (process.env.RESEND_API_KEY ?? "").trim();
    if (!apiKey) return { ok: false, skipped: true, reason: "not_configured" };

    const to = recipients(message?.to);
    if (!to.length) return { ok: false, skipped: true, reason: "no_recipient" };

    const html = String(message.html ?? "");
    const replyTo = (message.replyTo ?? "").trim();
    const attachments = (message.attachments ?? []).filter((a) => a && a.filename && a.content);

    const res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        from: emailFrom(),
        to: to.length === 1 ? to[0] : to,
        reply_to: EMAIL_SHAPE.test(replyTo) ? replyTo : emailReplyTo(),
        subject: cleanSubject(String(message.subject ?? "")),
        html,
        text: (message.text ?? "").trim() || htmlToText(html),
        ...(attachments.length ? { attachments } : {}),
      }),
    });

    if (!res || !res.ok) {
      let detail: string | undefined;
      try {
        detail = (await res.text()).slice(0, 300);
      } catch {
        /* a body we cannot read changes nothing */
      }
      console.error("email not accepted by Resend:", res?.status, detail ?? "");
      return { ok: false, skipped: false, reason: "provider_error", status: res?.status, detail };
    }

    let id: string | null = null;
    try {
      const body = (await res.json()) as { id?: unknown } | null;
      id = typeof body?.id === "string" ? body.id : null;
    } catch {
      /* accepted — the id is informational only */
    }
    return { ok: true, id };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error("email send failed:", detail);
    return { ok: false, skipped: false, reason: "network_error", detail };
  }
}

/** Boolean shorthand for `deliverEmail`. Never throws. */
export async function sendEmail(message: EmailMessage): Promise<boolean> {
  return (await deliverEmail(message)).ok;
}
