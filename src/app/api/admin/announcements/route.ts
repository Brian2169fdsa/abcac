import { NextResponse } from "next/server";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { broadcastToMembers } from "@/lib/notifications-broadcast";
import { isEmailConfigured, sendEmail } from "@/lib/email";
import { announcementEmail } from "@/lib/email-templates";

export const runtime = "nodejs";

type Audience = "abcac_announcements" | "icrc_updates";

const AUDIENCES: Record<Audience, { column: string; label: string }> = {
  abcac_announcements: { column: "abcac_announcements", label: "ABCAC announcements" },
  icrc_updates: { column: "icrc_updates", label: "IC&RC updates" },
};

/** PostgREST page size for the recipient lookup (its hard cap is 1,000 rows). */
const LOOKUP_PAGE = 1000;
/** Rows per inbox insert. */
const INSERT_CHUNK = 500;
/** Email requests in flight at once. */
const EMAIL_BATCH = 10;

export async function POST(req: Request) {
  // 1. Re-check the cookie session is an admin before doing anything privileged.
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile || !isAdminRole(profile.portal_role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // 2. Parse + validate the payload.
  let body: { subject?: string; body?: string; audience?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const subject = (body.subject ?? "").trim();
  const message = (body.body ?? "").trim();
  const audience = (body.audience ?? "") as Audience;

  if (!subject || !message) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  if (!(audience in AUDIENCES)) {
    return NextResponse.json({ error: "invalid_audience" }, { status: 400 });
  }
  const { column, label } = AUDIENCES[audience];

  // 3. Use the service role (RLS-bypassing) ONLY now that we've confirmed admin.
  const admin = createSupabaseAdminClient();

  // Fetch opted-in members: notification_preferences.<column> = true, joined to
  // an APPROVED profile (pending / rejected / suspended accounts are not
  // members and get no broadcast). PostgREST returns at most 1,000 rows per
  // request, so page through the whole list in a stable order.
  type Recipient = { id: string; email: string | null; first_name: string | null; last_name: string | null };
  const byId = new Map<string, Recipient>();
  for (let from = 0; ; from += LOOKUP_PAGE) {
    const { data: prefs, error: prefsErr } = await admin
      .from("notification_preferences")
      .select("member_id, profiles!inner(id, email, first_name, last_name, account_status)")
      .eq(column, true)
      .eq("profiles.account_status", "approved")
      .order("member_id", { ascending: true })
      .range(from, from + LOOKUP_PAGE - 1);

    if (prefsErr) {
      return NextResponse.json({ error: "lookup_failed" }, { status: 500 });
    }
    const page = (prefs ?? []) as any[];
    for (const row of page) {
      const p = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      if (p?.id) {
        byId.set(p.id as string, { id: p.id as string, email: p.email ?? null, first_name: p.first_name ?? null, last_name: p.last_name ?? null });
      }
    }
    if (page.length < LOOKUP_PAGE) break;
  }
  const recipients = Array.from(byId.values());

  if (recipients.length === 0) {
    return NextResponse.json({ ok: true, recipients: 0, emailed: 0, emailFailed: 0 });
  }

  // 4. Insert an admin→member message into each opted-in member's inbox.
  const rows = recipients.map((r) => ({
    member_id: r.id,
    from_name: "ABCAC Admin",
    sender_role: "admin",
    subject,
    body: message,
    is_read: false,
  }));

  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error: insertErr } = await admin.from("messages").insert(rows.slice(i, i + INSERT_CHUNK));
    if (insertErr) {
      // `delivered` = inbox messages already written by earlier chunks.
      return NextResponse.json({ error: "insert_failed", delivered: i }, { status: 500 });
    }
  }

  // 4b. BEST-EFFORT: also fan a member-facing in-app notification out to the
  // membership so the Notifications stream has an admin-driven producer (not
  // just the DB triggers). Only the ABCAC-announcements audience is governed by
  // the abcac_announcements preference the broadcast honors, so we scope the
  // notification fan-out to that audience. A broadcast failure must NEVER fail
  // the announcement send — swallow it.
  if (audience === "abcac_announcements") {
    try {
      await broadcastToMembers(admin, {
        title: subject,
        body: message,
        link: "/account",
        category: "announcement",
      });
    } catch {
      // best-effort: the inbox message already delivered; ignore notify errors.
    }
  }

  // 5. Best-effort email to each recipient: the shared announcement template
  // (text part, reply-to, and a link to change preferences) through the one
  // delivery wrapper. Sent in small sequential batches (EMAIL_BATCH requests in
  // flight at most) and every outcome is counted. When email is not configured
  // nothing is attempted and the response says so (`emailConfigured: false`).
  let emailed = 0;
  let emailFailed = 0;
  const emailConfigured = isEmailConfigured();
  if (emailConfigured) {
    const rendered = announcementEmail({ subject, message, categoryLabel: label });
    const withEmail = recipients.filter((r) => !!r.email);
    for (let i = 0; i < withEmail.length; i += EMAIL_BATCH) {
      const results = await Promise.all(
        // `sendEmail` never throws: a single failed email never fails the broadcast.
        withEmail.slice(i, i + EMAIL_BATCH).map((r) => sendEmail({ to: r.email as string, ...rendered })),
      );
      for (const ok of results) {
        if (ok) emailed += 1;
        else emailFailed += 1;
      }
    }
  }

  // 6. Best-effort audit log.
  try {
    await admin.from("admin_audit_log").insert({
      admin_id: user.id,
      action: "announcement_broadcast",
      target_table: "messages",
      target_id: null,
      details: { audience, label, subject, recipients: recipients.length, emailed, email_failed: emailFailed, email_configured: emailConfigured },
    });
  } catch {
    // best-effort
  }

  return NextResponse.json({ ok: true, recipients: recipients.length, emailed, emailFailed, emailConfigured });
}
