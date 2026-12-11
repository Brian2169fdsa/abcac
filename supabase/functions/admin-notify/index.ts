// ABCAC — admin-notify Edge Function
// Sends a transactional email to a member when an admin acts on their
// record (CEU approved/rejected, document reviewed, application status, etc.).
//
// This is the secure, server-side home for privileged actions: it runs with
// the SERVICE_ROLE key (never exposed to the browser) and is the natural
// place to later add Stripe charge creation and other privileged operations.
//
// Deploy:
//   supabase functions deploy admin-notify
//   supabase secrets set RESEND_API_KEY=... RESEND_FROM_EMAIL=noreply@abcac.org
//   supabase secrets set SITE_URL=https://<the host the portal is served from>
//
// SITE_URL is the base of the portal link in the email and must match the app's
// NEXT_PUBLIC_SITE_URL (Edge Functions cannot read the app's environment). No
// domain is written in this file: with SITE_URL unset the email is still sent,
// without the link, and a warning is logged.
//
// The admin console calls this best-effort (non-blocking): the DB write is the
// source of truth, so email failure never blocks an admin action.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
if (!SITE_URL) console.warn("admin-notify: SITE_URL is not set — emails are sent without a portal link");

/** Escape a value for an HTML text node or a double-quoted attribute. */
function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c]);
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authHeader = req.headers.get("Authorization") ?? "";

    // Verify the caller is a signed-in admin before doing anything privileged.
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "unauthorized" }, 401);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: profile } = await admin
      .from("profiles").select("portal_role").eq("id", user.id).single();
    if (!["admin", "superadmin"].includes(profile?.portal_role)) {
      return json({ error: "forbidden" }, 403);
    }

    const { member_id, subject, message } = await req.json();
    if (!member_id || !subject) return json({ error: "missing fields" }, 400);

    const { data: member } = await admin
      .from("profiles").select("email, first_name").eq("id", member_id).single();
    if (!member?.email) return json({ error: "member email not found" }, 404);

    const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
    if (!RESEND_API_KEY) {
      // Email not configured yet — succeed quietly so the admin flow is unaffected.
      return json({ ok: true, emailed: false, reason: "RESEND_API_KEY not set" });
    }

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: Deno.env.get("RESEND_FROM_EMAIL") ?? "noreply@abcac.org",
        to: member.email,
        // A subject is a mail header: one line, sent as typed (never HTML-escaped).
        subject: String(subject).replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim(),
        // Everything staff typed is escaped; line breaks are kept.
        html: `<p>${String(member.first_name ?? "").trim() ? `Hi ${esc(String(member.first_name).trim())},` : "Hello,"}</p>
               <p>${esc(String(message ?? subject).trim()).replace(/\r?\n/g, "<br/>")}</p>
               ${SITE_URL ? `<p>You can view the details in your <a href="${esc(SITE_URL + "/account")}">ABCAC Member Portal</a>.</p>` : ""}
               <p>— Arizona Board for Certification of Addiction Counselors</p>`,
      }),
    });

    return json({ ok: res.ok, emailed: res.ok });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
