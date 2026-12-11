"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { siteConfig } from "@/lib/site-config";
import { isAdminRole } from "@/lib/auth/roles";
import { deliverEmail, type EmailResult } from "@/lib/email";
import { escapeHtml, nameChangeDecisionEmail, reciprocityDecisionEmail } from "@/lib/email-templates";

// Admin approve/deny decisions for the request tables that are NOT verification
// (verification keeps its dedicated one-click decideVerification flow). This
// server action is ADMIN-GATED (re-checks portal_role='admin' on the
// cookie-bound session; never trusts the client) and for each decision it:
//   (a) writes the result + a decided timestamp on the row,
//   (b) records a best-effort admin_audit_log entry,
//   (c) emails the member the outcome using the shared templates
//       (src/lib/email-templates.ts) through `deliverEmail` (src/lib/email.ts).
//       When an email that should have gone out did not (email not configured,
//       provider error), the result carries `emailWarning` so staff are told.
//
// For reciprocity OUT-of-Arizona transfers that are APPROVED, it also sends an
// outbound notification email to the destination board email captured on the
// request.

type DecisionResult = { ok: true; emailWarning?: string } | { ok: false; error: string };

const SUPPORTED = new Set(["name_change_requests", "reciprocity_requests"]);

export async function decideRequest(
  table: string,
  id: string,
  decision: "approve" | "deny" | "reopen",
  note?: string,
): Promise<DecisionResult> {
  if (!id || !SUPPORTED.has(table)) return { ok: false, error: "bad_request" };
  if (decision !== "approve" && decision !== "deny" && decision !== "reopen") {
    return { ok: false, error: "bad_request" };
  }
  note = typeof note === "string" ? note.trim().slice(0, 2000) || undefined : undefined;

  // 1. Admin gate.
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();

  // 1b. The request must exist, and a decision only applies to a pending one.
  //     Without this a double click (or two staff working the same queue)
  //     re-sends the outcome emails and, for reciprocity, re-notifies the
  //     destination board.
  const { data: current, error: loadError } = await admin
    .from(table)
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (loadError) return { ok: false, error: loadError.message };
  if (!current) return { ok: false, error: "not_found" };
  const pending = !current.status || current.status === "pending";
  if (decision !== "reopen" && !pending) return { ok: false, error: "already_decided" };
  if (decision === "reopen" && pending) return { ok: false, error: "not_decided" };

  // 2. Approving a name change must also write the requested new name back to
  //    the member's canonical profile — otherwise approval is cosmetic and the
  //    displayed/certificate name stays stale. This runs BEFORE the status
  //    write so a failed profile update is reported to staff and the request
  //    stays pending, instead of the member being told "approved" while their
  //    record still shows the old name. `new_name` is a single full-name
  //    string; split it into first/last to match the profiles columns.
  //    Service-role write, already guarded by the admin re-check above.
  if (decision === "approve" && table === "name_change_requests") {
    const fullName = String(current.new_name ?? "").trim();
    if (!current.member_id || !fullName) return { ok: false, error: "missing_new_name" };
    // name_change_requests stores ONE free-text `new_name` (no structured
    // first/middle/last columns), so the split has to be inferred:
    //   "First Last"            → first / last, middle cleared.
    //   "First X Y…" (3+ words) → depends on the name on file:
    //     • the member has NO middle name today → everything after the first
    //       word is the last name ("Juan Del Rio" → last "Del Rio"). Someone
    //       with no middle name is far more likely to have a multi-word surname
    //       than to be adding a middle name through a name change.
    //     • the member HAS a middle name (or the profile could not be read) →
    //       second word is the middle name, the rest the last name, as before.
    //   Either way staff can correct it in the member cockpit. middle_name is
    //   always written so a stale one is not kept.
    const parts = fullName.split(/\s+/);
    const firstName = parts[0];
    let hasMiddleOnFile = true; // unknown → keep the long-standing behaviour
    if (parts.length > 2) {
      const { data: onFile, error: onFileError } = await admin
        .from("profiles")
        .select("middle_name")
        .eq("id", current.member_id)
        .maybeSingle();
      if (!onFileError && onFile) {
        hasMiddleOnFile = String((onFile as { middle_name?: string | null }).middle_name ?? "").trim() !== "";
      }
    }
    const splitMiddle = parts.length > 2 && hasMiddleOnFile;
    const middleName = splitMiddle ? parts[1] : null;
    const lastName = splitMiddle ? parts.slice(2).join(" ") : parts.slice(1).join(" ");
    const { error: profileError } = await admin
      .from("profiles")
      .update({ first_name: firstName, middle_name: middleName, last_name: lastName })
      .eq("id", current.member_id);
    if (profileError) return { ok: false, error: `Could not update the member's name: ${profileError.message}` };
  }

  // 3. Write the decision + timestamp. completed|rejected map onto the existing
  //    status vocabulary so existing queues/badges stay consistent.
  const status = decision === "approve" ? "completed" : decision === "deny" ? "rejected" : "pending";
  const now = new Date().toISOString();

  // reviewed_by / decided_at exist ONLY on reciprocity_requests (migration 017).
  // name_change_requests (migration 001) has only status/admin_notes/
  // submitted_at/reviewed_at, so writing those columns to it errors
  // ("column does not exist") and the decision never persists.
  const hasReviewerCols = table === "reciprocity_requests";
  const patch: Record<string, unknown> = { status };
  if (decision === "reopen") {
    patch.reviewed_at = null;
    if (hasReviewerCols) {
      patch.reviewed_by = null;
      patch.decided_at = null;
    }
  } else {
    patch.reviewed_at = now;
    if (hasReviewerCols) {
      patch.reviewed_by = user.id;
      patch.decided_at = now;
    }
    // Always written: null clears a note left by an earlier, reopened decision
    // so the member is never shown a stale reason.
    patch.admin_notes = note ?? null;
  }

  const { data: updated, error } = await admin
    .from(table)
    .update(patch)
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  const row = { ...current, ...(updated ?? {}) };

  // 4. Best-effort audit log.
  try {
    await admin.from("admin_audit_log").insert({
      admin_id: user.id,
      action: `${table}_${status}`,
      target_table: table,
      target_id: id,
      details: note ? { note } : null,
    });
  } catch { /* best-effort */ }

  revalidatePath("/admin/requests");
  revalidatePath("/account/requests");

  // Reopen does not email anyone.
  if (decision === "reopen") return { ok: true };

  // 5. Resolve the member's email for the outcome notification.
  let memberEmail: string | null = null;
  let memberFirstName: string | null = null;
  if (row?.member_id) {
    const { data: m } = await admin
      .from("profiles")
      .select("email,first_name,last_name")
      .eq("id", row.member_id)
      .maybeSingle();
    memberEmail = m?.email ?? null;
    memberFirstName = m?.first_name ?? null;
  }

  const approved = decision === "approve";
  // Every email that should have gone out but did not, in words for staff.
  const notSent: string[] = [];
  const track = (who: string, result: EmailResult) => {
    if (result.ok) return;
    notSent.push(`${who} (${result.skipped ? (result.reason === "not_configured" ? "email sending is not set up on this site" : "no usable email address") : "the email could not be delivered"})`);
  };

  // 6a. Member outcome email — shared templates, sent through the one delivery
  //     wrapper. Best-effort: the decision is already saved.
  if (memberEmail) {
    if (table === "name_change_requests") {
      track(
        "the member",
        await deliverEmail({
          to: memberEmail,
          ...nameChangeDecisionEmail({ name: memberFirstName, approved, newName: String(row?.new_name ?? ""), note }),
        }),
      );
    } else if (table === "reciprocity_requests") {
      track(
        "the member",
        await deliverEmail({
          to: memberEmail,
          ...reciprocityDecisionEmail({
            name: memberFirstName,
            approved,
            outbound: row?.direction === "out_of_az",
            credential: row?.credential ?? null,
            destination: row?.destination ?? null,
            note,
          }),
        }),
      );
    }
  }

  // 6b. OUT-transfer approval → notify the destination board.
  if (table === "reciprocity_requests" && approved && row?.direction === "out_of_az" && row?.destination_board_email) {
    track("the receiving board", await deliverEmail({ to: row.destination_board_email, ...boardNoticeEmail(row) }));
  }

  if (notSent.length) {
    return {
      ok: true,
      emailWarning: `The decision was saved, but an email was NOT sent to ${notSent.join(" or to ")}. Please follow up another way.`,
    };
  }
  return { ok: true };
}

/**
 * Notice to the board receiving an outbound IC&RC transfer. There is no shared
 * template for this one (it goes to another organization, not a member), so it
 * is built here — every value escaped, plain-text part included — and still
 * sent through `deliverEmail`.
 */
function boardNoticeEmail(row: Record<string, unknown>): { subject: string; html: string; text: string } {
  const org = siteConfig.shortName;
  const board = String(row.destination ?? "").trim();
  const credential = String(row.credential ?? "").trim();
  const feeCollected = row.payment_status === "paid";
  const greetingLine = board ? `To ${board},` : "Hello,";
  const lines = [
    `${org} (an IC&RC member board) is initiating an outbound IC&RC reciprocity transfer of one of our certified counselors${credential ? ` holding the ${credential} credential` : ""} to your board.`,
    "Please reply to this message to coordinate receipt of the transfer documentation.",
    ...(feeCollected ? [`The IC&RC transfer fee has been collected by ${org}.`] : []),
  ];
  const signature = `${org} — ${siteConfig.name}`;
  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#111111;line-height:1.5">`,
    `<p>${escapeHtml(greetingLine)}</p>`,
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p style="color:#6b7280;font-size:14px">Questions? Email <a href="${escapeHtml(siteConfig.contact.emailHref)}">${escapeHtml(siteConfig.contact.email)}</a> or call ${escapeHtml(siteConfig.contact.phone)}.</p>`,
    `<p style="color:#6b7280;font-size:12px;margin-top:24px">${escapeHtml(signature)}</p>`,
    `</div>`,
  ].join("\n");
  const text = [greetingLine, ...lines, `Questions? Email ${siteConfig.contact.email} or call ${siteConfig.contact.phone}.`, signature].join("\n\n");
  return { subject: `IC&RC reciprocity transfer from ${org}`, html, text };
}
