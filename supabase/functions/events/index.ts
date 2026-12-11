// ABCAC — events Edge Function
// Single entry point for Supabase Database Webhooks. Sends the right email
// when a row is inserted:
//   • profiles                 → welcome email to the new member
//   • documents                → "new document to review" alert to admins
//   • ceu_records              → "new CEU to review" alert to admins
//   • name_change_requests     → alert to admins
//   • verification_requests    → alert to admins
//   • reciprocity_requests     → alert to admins
//
// Deploy (called by Supabase webhooks, no end-user JWT):
//   supabase functions deploy events --no-verify-jwt
//   supabase secrets set RESEND_API_KEY=... RESEND_FROM_EMAIL=noreply@abcac.org ADMIN_EMAIL=abcac@abcac.org
//   supabase secrets set SITE_URL=https://<the host the portal is served from>
//
// SITE_URL is the base of every link in these emails. It must be the same host
// as the app's NEXT_PUBLIC_SITE_URL (Edge Functions cannot read the app's
// environment). No domain is written in this file: with SITE_URL unset the
// emails are still sent, WITHOUT links, and a warning is logged.
//
// Wire each table's INSERT to this function as a Database Webhook (see
// AUTOMATIONS.md). All sends are best-effort; failures are logged, not thrown.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FROM = Deno.env.get("RESEND_FROM_EMAIL") ?? "noreply@abcac.org";

/** The ONE read of the site base URL: scheme + host, no trailing slash, "" when unset/invalid. */
const SITE_URL = (() => {
  const raw = (Deno.env.get("SITE_URL") ?? "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : "";
  } catch {
    return "";
  }
})();
if (!SITE_URL) console.warn("events: SITE_URL is not set — emails are sent without links");

/** Escape a value for an HTML text node or a double-quoted attribute. */
function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);
}

/** Escaped, with line breaks kept — for staff notes. */
function escLines(value: unknown): string {
  return esc(String(value ?? "").trim()).replace(/\r?\n/g, "<br/>");
}

/** A paragraph linking to an internal path (e.g. "/admin/approvals"); "" when SITE_URL is unset. */
function linkTo(path: string, label: string): string {
  if (!SITE_URL) return "";
  return `<p><a href="${esc(SITE_URL + path)}">${esc(label)}</a></p>`;
}

/** "under_review" → "under review". */
function words(value: unknown): string {
  return String(value ?? "").replace(/_/g, " ").trim();
}

/** A staff note block, or "" when there is none. */
function staffNote(value: unknown): string {
  const text = String(value ?? "").trim();
  return text ? `<p><strong>Note from ABCAC staff:</strong><br/>${escLines(text)}</p>` : "";
}

/** Subjects are mail headers: one line, no control characters, never HTML-escaped. */
function subjectLine(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
}

Deno.serve(async (req) => {
  try {
    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    if (!RESEND_API_KEY) return ok({ emailed: false, reason: "RESEND_API_KEY not set" });

    const payload = await req.json();
    const table: string = payload.table;
    const record = payload.record ?? {};
    const type: string = payload.type; // INSERT / UPDATE / DELETE

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Status-change notifications to the member (fired by UPDATE triggers).
    if (type === "UPDATE") {
      return await handleStatusChange(admin, table, record);
    }
    if (type !== "INSERT") return ok({ skipped: true });

    if (table === "profiles") {
      await send(record.email, "Welcome to the ABCAC Member Portal",
        `<p>Welcome${record.first_name ? " " + esc(record.first_name) : ""}!</p>
         <p>Your ABCAC Member Portal account is ready. Sign in to complete your
         profile, upload documents, track CEUs, and manage your certifications.</p>
         ${linkTo("/account", "Open the member portal")}`);
      return ok({ emailed: true, kind: "welcome" });
    }

    // Everything else is an admin review alert.
    const memberName = await lookupMember(admin, record.member_id ?? record.supervisor_id);
    const labels: Record<string, string> = {
      documents: "a new document",
      ceu_records: "a new CEU submission",
      name_change_requests: "a name change request",
      verification_requests: "a verification request",
      reciprocity_requests: "an IC&RC reciprocity request",
    };
    const label = labels[table];
    if (!label) return ok({ skipped: true, table });
    // Where staff review each kind of submission.
    const reviewPaths: Record<string, string> = {
      documents: "/admin/documents",
      ceu_records: "/admin/ceus",
      name_change_requests: "/admin/requests",
      verification_requests: "/admin/requests",
      reciprocity_requests: "/admin/requests",
    };

    const admins = await adminEmails(admin);
    if (!admins.length) return ok({ emailed: false, reason: "no admin recipients" });

    await send(admins, "ABCAC: " + label + " needs review",
      `<p>${esc(memberName)} submitted ${esc(label)} in the member portal.</p>
       ${linkTo(reviewPaths[table] ?? "/admin", "Review it in the admin console")}`);
    return ok({ emailed: true, kind: "admin_alert", table });
  } catch (err) {
    console.error("events error", err);
    return ok({ error: String(err) });
  }
});

async function handleStatusChange(admin: ReturnType<typeof createClient>, table: string, record: Record<string, unknown>) {
  // New member account submitted for approval → alert ABCAC staff.
  if (table === "profiles") {
    const admins = await adminEmails(admin);
    if (!admins.length) return ok({ skipped: true, reason: "no admin recipients" });
    const who = ((String(record.first_name ?? "") + " " + String(record.last_name ?? "")).trim()) || String(record.email ?? "A new applicant");
    await send(admins, "ABCAC: new account awaiting approval",
      `<p>${esc(who)} submitted their member portal registration and is awaiting approval.</p>
       ${linkTo("/admin/approvals", "Review it in the admin console")}`);
    return ok({ emailed: true, kind: "account_submitted" });
  }

  const status = String(record.status ?? "");
  const memberId = record.member_id as string | undefined;
  if (!memberId) return ok({ skipped: true, reason: "no member_id" });

  const { data: member } = await admin.from("profiles").select("email,first_name").eq("id", memberId).single();
  if (!member?.email) return ok({ skipped: true, reason: "no member email" });
  const firstName = String(member.first_name ?? "").trim();
  const hi = `<p>${firstName ? `Hi ${esc(firstName)},` : "Hello,"}</p>`;

  let subject = "";
  let body = "";
  if (table === "applications") {
    // Readable wording for the statuses a member is told about; anything else
    // falls back to the status in plain words ("pending payment").
    const applicationCopy: Record<string, { subject: string; sentence: string }> = {
      submitted: { subject: "We received your ABCAC application", sentence: "has been received" },
      under_review: { subject: "Your ABCAC application is under review", sentence: "is now under review" },
      approved: { subject: "Your ABCAC application was approved", sentence: "has been approved" },
      rejected: { subject: "Update on your ABCAC application", sentence: "was not approved" },
      pending_payment: { subject: "Payment needed for your ABCAC application", sentence: "is waiting for payment" },
    };
    const readable = words(status) || "updated";
    const copy = applicationCopy[status] ?? { subject: `Your ABCAC application: ${readable}`, sentence: `is now: ${readable}` };
    const kind = words(record.app_type) || "certification";
    subject = copy.subject;
    body = `${hi}<p>Your ${esc(kind)} application${record.cert_type ? ` for ${esc(record.cert_type)}` : ""} <strong>${esc(copy.sentence)}</strong>.</p>${linkTo("/account/applications", "View your applications in the member portal")}`;
  } else if (table === "documents") {
    if (status !== "approved" && status !== "rejected") return ok({ skipped: true });
    const approved = status === "approved";
    subject = approved ? "Your ABCAC document was approved" : "Your ABCAC document was not approved";
    body = `${hi}<p>Your document “${esc(record.file_name)}” <strong>${approved ? "has been approved" : "was not approved"}</strong>.</p>${staffNote(record.admin_notes)}${linkTo("/account/documents", "View your documents in the member portal")}`;
  } else if (table === "ceu_records") {
    if (status !== "approved" && status !== "rejected") return ok({ skipped: true });
    const approved = status === "approved";
    subject = approved ? "Your ABCAC CEU submission was approved" : "Your ABCAC CEU submission was not approved";
    // The staff note is included for CEUs exactly as it is for documents.
    body = `${hi}<p>Your CEU “${esc(record.course_name)}” <strong>${approved ? "has been approved" : "was not approved"}</strong>.</p>${staffNote(record.admin_notes)}${linkTo("/account/ceus", "View your CEUs in the member portal")}`;
  } else {
    return ok({ skipped: true, table });
  }

  await send(member.email, subject, body);
  return ok({ emailed: true, kind: "status_change", table });
}

async function lookupMember(admin: ReturnType<typeof createClient>, id?: string) {
  if (!id) return "A member";
  const { data } = await admin.from("profiles").select("first_name,last_name,email").eq("id", id).single();
  if (!data) return "A member";
  return ((data.first_name ?? "") + " " + (data.last_name ?? "")).trim() || data.email || "A member";
}

async function adminEmails(admin: ReturnType<typeof createClient>) {
  const list: string[] = [];
  const { data } = await admin.from("profiles").select("email").in("portal_role", ["admin", "superadmin"]);
  (data ?? []).forEach((r: { email: string }) => { if (r.email) list.push(r.email); });
  const fallback = Deno.env.get("ADMIN_EMAIL");
  if (!list.length && fallback) list.push(fallback);
  return list;
}

async function send(to: string | string[], subject: string, html: string) {
  const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject: subjectLine(subject), html }),
  });
  if (!res.ok) console.error("resend failed", await res.text());
}

function ok(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
