import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { checkRateLimit, getClientIp } from "@/lib/public-rate-limit";
import { siteConfig } from "@/lib/site-config";

export const runtime = "nodejs";

interface Attachment {
  filename: string;
  content: string; // base64
}

/** One stored file, as recorded in contact_messages.attachments. */
interface StoredAttachment {
  name: string;
  path: string;
}

/** Private bucket created by migration 063. */
const ATTACHMENT_BUCKET = "board-applications";

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

function attachmentContentType(filename: string): string {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

/**
 * Store the submitted resume / references so the admin Inbox can link to them.
 *
 * The files used to exist only as Resend email attachments, which the console
 * cannot read and which are lost whenever the (best-effort) email send fails.
 * Uploading is likewise best-effort: a storage failure must never cost ABCAC
 * the application itself, so this resolves to whatever it managed to store and
 * the caller still persists the text summary.
 */
async function storeAttachments(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  attachments: Attachment[],
): Promise<StoredAttachment[]> {
  if (!attachments.length) return [];
  const folder = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}`;
  const stored: StoredAttachment[] = [];
  for (const attachment of attachments) {
    // Object-key hygiene: the submitted filename is attacker-controlled, so
    // keep only safe characters and strip leading dots (".." / hidden names).
    const safeName =
      attachment.filename.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(-120) || "attachment";
    try {
      const { error } = await admin.storage
        .from(ATTACHMENT_BUCKET)
        .upload(`${folder}/${safeName}`, Buffer.from(attachment.content, "base64"), {
          contentType: attachmentContentType(safeName),
          upsert: false,
        });
      if (error) throw error;
      stored.push({ name: attachment.filename, path: `${folder}/${safeName}` });
    } catch (detail) {
      // Logged for staff; the application is still recorded below.
      console.error(`[api/board-application:store-attachment] ${String((detail as { message?: string })?.message ?? detail)}`);
    }
  }
  return stored;
}

export async function POST(req: Request) {
  // Per-IP abuse protection, matching the other public form endpoints.
  const ip = getClientIp(req);
  const rl = checkRateLimit("board-application", ip);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  let body: Awaited<ReturnType<Request["json"]>>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const {
    fullName,
    preferredName,
    email,
    phone,
    mailingAddress,
    jobTitle,
    organization,
    yearsInField,
    certifications,
    certificationOther,
    whyJoin,
    strengths,
    experience,
    quarterlyMeetings,
    quarterlyExplain,
    committees,
    committeesExplain,
    attachments,
  } = body ?? {};

  if (!fullName || !email || !phone || !whyJoin) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }

  const certs = Array.isArray(certifications) ? certifications.join(", ") : "";
  const summaryRows: [string, string][] = [
    ["Full Name", fullName],
    ["Preferred Name", preferredName],
    ["Email", email],
    ["Phone", phone],
    ["Mailing Address", mailingAddress],
    ["Current Job Title", jobTitle],
    ["Organization / Employer", organization],
    ["Years in Field", yearsInField],
    ["Certifications", [certs, certificationOther].filter(Boolean).join(certs && certificationOther ? ", Other: " : "Other: ")],
    ["Why join the Board", whyJoin],
    ["Strengths / skills", strengths],
    ["Certification / credentialing / ethics experience", experience],
    ["Available for quarterly meetings", [quarterlyMeetings, quarterlyExplain].filter(Boolean).join(" — ")],
    ["Willing to join committees", [committees, committeesExplain].filter(Boolean).join(" — ")],
  ];

  const html = `<h2>ABCAC Board Member Application</h2>${summaryRows
    .map(([k, v]) => `<p><strong>${escapeHtml(k)}:</strong><br>${escapeHtml(v ?? "—") || "—"}</p>`)
    .join("")}`;

  const validAttachments: Attachment[] = Array.isArray(attachments)
    ? attachments.filter((a: Attachment) => a && a.filename && a.content)
    : [];

  // Source of truth: ALWAYS persist the text summary to contact_messages so the
  // admin Inbox has a record, regardless of the (best-effort) email outcome.
  // The resume and any references are uploaded to private storage first and
  // indexed on the row, so the Inbox can link to the documents themselves.
  const message = `BOARD MEMBER APPLICATION\n\n${summaryRows.map(([k, v]) => `${k}: ${v ?? "—"}`).join("\n")}${
    validAttachments.length ? `\n\nAttachments submitted: ${validAttachments.map((a) => a.filename).join(", ")}` : ""
  }`;
  let persisted = false;
  try {
    const admin = createSupabaseAdminClient();
    let storedAttachments: StoredAttachment[] = [];
    try {
      storedAttachments = await storeAttachments(admin, validAttachments);
    } catch (detail) {
      console.error(`[api/board-application:store-attachments] ${String((detail as { message?: string })?.message ?? detail)}`);
    }
    const row = { name: fullName, email, phone: phone ?? null, message };
    const { error } = await admin
      .from("contact_messages")
      .insert({ ...row, attachments: storedAttachments });
    if (error) {
      // Retry without the attachment index: a deployment that has not yet run
      // migration 063 has no `attachments` column, and losing the links must
      // never cost ABCAC the application.
      console.error(`[api/board-application:persist-with-attachments] ${String(error.message ?? error)}`);
      const { error: fallbackError } = await admin.from("contact_messages").insert(row);
      if (fallbackError) throw fallbackError;
    }
    persisted = true;
  } catch {
    // Persistence failed — fall through; we may still notify via email below.
  }

  // Best-effort notification: email the office via Resend (with attachments).
  let emailed = false;
  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "ABCAC Website <noreply@abcac.org>",
          to: siteConfig.contact.email,
          reply_to: email,
          subject: `Board Member Application — ${fullName}`,
          html,
          attachments: validAttachments.map((a) => ({ filename: a.filename, content: a.content })),
        }),
      });
      emailed = res.ok;
    } catch {
      // Ignore — persistence above is the durable record.
    }
  }

  // Success if we either persisted the record or delivered the email.
  if (persisted || emailed) return NextResponse.json({ ok: true });

  return NextResponse.json({ error: "delivery_unavailable" }, { status: 502 });
}

function escapeHtml(s: string) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string),
  );
}
