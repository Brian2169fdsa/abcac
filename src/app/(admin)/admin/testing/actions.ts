"use server";

import { revalidatePath } from "next/cache";
import { isAdminRole } from "@/lib/auth/roles";
import { sendEmail } from "@/lib/email";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import {
  canConfirmAzbbheApproval,
  canMarkExamPreRegistered,
  canStartExamProcessing,
  isExamResult,
} from "@/lib/testing-requests";

type TestingDecision = "processing" | "pre_registered" | "on_hold" | "cancelled";
type Result = { ok: true } | { ok: false; error: string };

async function adminIdentity() {
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  return isAdminRole(profile?.portal_role) ? user.id : null;
}

export async function updateTestingRequest(id: string, status: TestingDecision, smtCandidateId: string, note: string): Promise<Result> {
  const adminId = await adminIdentity();
  if (!adminId) return { ok: false, error: "Not authorized." };
  if (!id || !["processing", "pre_registered", "on_hold", "cancelled"].includes(status)) return { ok: false, error: "Invalid request." };
  if (status === "pre_registered" && !smtCandidateId.trim()) return { ok: false, error: "Enter the SMT candidate or registration reference." };

  const admin = createSupabaseAdminClient();
  const { data: request } = await admin.from("testing_requests").select("*").eq("id", id).maybeSingle();
  if (!request) return { ok: false, error: "Testing request not found." };

  // An unpaid request must not reach SMT, and an AZBBHE licensure candidate
  // must not be pre-registered before staff have confirmed the approval letter
  // and number. "Request information" and "Cancel request" stay available on an
  // unpaid request so staff can still chase or close it out.
  if (status === "processing") {
    const gate = canStartExamProcessing(request);
    if (!gate.ok) return { ok: false, error: gate.reason };
  }
  if (status === "pre_registered") {
    const gate = canMarkExamPreRegistered(request);
    if (!gate.ok) return { ok: false, error: gate.reason };
  }

  const patch: Record<string, unknown> = { status, admin_notes: note.trim() || null };
  if (smtCandidateId.trim()) patch.smt_candidate_id = smtCandidateId.trim();
  if (status === "pre_registered") patch.preregistered_at = new Date().toISOString();
  const { error } = await admin.from("testing_requests").update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };

  const statusContent = status === "pre_registered"
    ? {
        title: "Your exam pre-registration is complete",
        body: "ABCAC completed your pre-registration with Schroeder Measurement Technologies (SMT). Watch for an SMT email with instructions to continue registration and schedule your exam.",
        subject: "ABCAC completed your IC&RC exam pre-registration",
      }
    : status === "on_hold"
      ? { title: "Your exam registration needs more information", body: note.trim() || "ABCAC needs additional information before completing your SMT pre-registration.", subject: "Update needed for your ABCAC exam registration" }
      : status === "processing"
        ? { title: "ABCAC started your exam pre-registration", body: "Your paid request is now being processed by the ABCAC testing team.", subject: "Your ABCAC exam registration is being processed" }
        : { title: "Your exam registration was cancelled", body: note.trim() || "Your ABCAC exam registration request was cancelled.", subject: "ABCAC exam registration update" };

  await Promise.all([
    admin.from("notifications").insert({ member_id: request.member_id, category: "application", title: statusContent.title, body: statusContent.body, link: "/account/testing" }),
    admin.from("messages").insert({ member_id: request.member_id, from_name: "ABCAC Testing Team", sender_role: "admin", subject: statusContent.title, body: statusContent.body }),
  ]);

  if (status === "pre_registered") {
    await admin.from("member_tasks").update({ status: "done" }).eq("member_id", request.member_id).eq("title", `Pre-register ${request.exam_code} exam candidate with SMT`).in("status", ["open", "in_progress"]);
  }

  const portalUrl = `${(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "")}/account/testing`;
  await sendEmail({
    to: request.tester_email || request.purchaser_email,
    subject: statusContent.subject,
    html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#13233b"><h2 style="color:#861f24">${escapeHtml(statusContent.title)}</h2><p>Hi ${escapeHtml(request.tester_first_name || request.purchaser_first_name)},</p><p>${escapeHtml(statusContent.body)}</p>${request.smt_candidate_id || smtCandidateId.trim() ? `<p><strong>SMT reference:</strong> ${escapeHtml(smtCandidateId.trim() || request.smt_candidate_id)}</p>` : ""}<p><a href="${portalUrl}" style="display:inline-block;background:#861f24;color:white;text-decoration:none;padding:12px 18px;border-radius:8px">View exam registration</a></p><p style="font-size:13px;color:#667085">Arizona Board for Certification of Addiction Counselors</p></div>`,
  });

  try { await admin.from("admin_audit_log").insert({ admin_id: adminId, action: `testing_request_${status}`, target_table: "testing_requests", target_id: id, details: { note: note.trim() || null, smt_candidate_id: smtCandidateId.trim() || null } }); } catch { /* best effort */ }
  revalidatePath("/admin/testing");
  revalidatePath(`/admin/testing/${id}`);
  revalidatePath("/account/testing");
  return { ok: true };
}

function escapeHtml(value: string) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string));
}

/**
 * Staff confirmation that the AZBBHE approval-to-test letter on the request
 * matches the applicant or license number the candidate gave. Until this is
 * recorded, canMarkExamPreRegistered refuses to send the candidate to SMT.
 */
export async function confirmAzbbheApproval(id: string): Promise<Result> {
  const adminId = await adminIdentity();
  if (!adminId) return { ok: false, error: "Not authorized." };
  if (!id) return { ok: false, error: "Invalid request." };

  const admin = createSupabaseAdminClient();
  const { data: request } = await admin.from("testing_requests")
    .select("id,azbbhe_approved,azbbhe_reference,azbbhe_letter_path,azbbhe_verified_at")
    .eq("id", id).maybeSingle();
  if (!request) return { ok: false, error: "Testing request not found." };

  const gate = canConfirmAzbbheApproval(request);
  if (!gate.ok) return { ok: false, error: gate.reason };

  const { error } = await admin.from("testing_requests")
    .update({ azbbhe_verified_at: new Date().toISOString(), azbbhe_verified_by: adminId })
    .eq("id", id);
  if (error) return { ok: false, error: "Could not record the AZBBHE confirmation." };

  revalidatePath(`/admin/testing/${id}`);
  return { ok: true };
}

/**
 * Attach an AZBBHE approval-to-test letter that staff hold rather than the
 * member — a letter emailed to ABCAC, or one a member's own upload failed to
 * save, and every request filed before the member-side upload existed. Without
 * this, such a request could never be confirmed and so never pre-registered.
 * The file goes into the member's own folder in the private member-documents
 * bucket, so the member can see it too.
 */
export async function attachAzbbheLetterForStaff(id: string, path: string, name: string): Promise<Result> {
  const adminId = await adminIdentity();
  if (!adminId) return { ok: false, error: "Not authorized." };
  if (!id) return { ok: false, error: "Invalid request." };

  const admin = createSupabaseAdminClient();
  const { data: request } = await admin.from("testing_requests").select("id,member_id").eq("id", id).maybeSingle();
  if (!request) return { ok: false, error: "Testing request not found." };
  if (!path.startsWith(`${request.member_id}/testing/${id}/`)) return { ok: false, error: "Invalid AZBBHE approval letter upload." };

  const { error } = await admin.from("testing_requests")
    // A newly attached letter needs confirming again before pre-registration.
    .update({ azbbhe_letter_path: path, azbbhe_letter_name: name.trim().slice(0, 255) || "AZBBHE approval letter", azbbhe_verified_at: null, azbbhe_verified_by: null })
    .eq("id", id);
  if (error) return { ok: false, error: "Could not attach the AZBBHE approval letter." };

  revalidatePath(`/admin/testing/${id}`);
  revalidatePath("/account/testing");
  return { ok: true };
}

export type ExamResultInput = {
  examDate: string;
  examScore: string;
  examResult: string;
  scoreReportPath?: string;
  scoreReportName?: string;
};

/**
 * Record the SMT exam outcome on the request the exam was registered under.
 * The score is stored exactly as SMT reports it — ABCAC sets no scale or
 * passing threshold here; pass or fail comes from the score report.
 */
export async function recordExamResult(id: string, input: ExamResultInput): Promise<Result> {
  const adminId = await adminIdentity();
  if (!adminId) return { ok: false, error: "Not authorized." };
  if (!id) return { ok: false, error: "Invalid request." };
  if (!isExamResult(input.examResult)) return { ok: false, error: "Select pass or fail." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.examDate)) return { ok: false, error: "Enter the exam date." };
  const score = input.examScore.trim().slice(0, 60);
  if (!score) return { ok: false, error: "Enter the score exactly as SMT reported it." };

  const admin = createSupabaseAdminClient();
  const { data: request } = await admin.from("testing_requests").select("id,member_id,exam_code").eq("id", id).maybeSingle();
  if (!request) return { ok: false, error: "Testing request not found." };

  const patch: Record<string, unknown> = {
    exam_date: input.examDate,
    exam_score: score,
    exam_result: input.examResult,
    exam_result_recorded_at: new Date().toISOString(),
    exam_result_recorded_by: adminId,
  };
  // The score report lives in the member's own folder in the private
  // member-documents bucket, so the member reads it by signed URL.
  if (input.scoreReportPath && input.scoreReportPath.startsWith(`${request.member_id}/testing/${id}/`)) {
    patch.exam_score_report_path = input.scoreReportPath;
    patch.exam_score_report_name = (input.scoreReportName ?? "SMT score report").trim().slice(0, 255);
  } else if (input.scoreReportPath) {
    return { ok: false, error: "Invalid score report upload." };
  }

  const { error } = await admin.from("testing_requests").update(patch).eq("id", id);
  if (error) return { ok: false, error: "Could not save the exam result." };

  const passed = input.examResult === "pass";
  try {
    await admin.from("notifications").insert({
      member_id: request.member_id,
      category: "application",
      title: `Your ${request.exam_code} exam result is available`,
      body: passed
        ? `ABCAC recorded a passing result for your ${request.exam_code} exam. Open Exam Registration to see the score and score report.`
        : `ABCAC recorded the result of your ${request.exam_code} exam. Open Exam Registration to see the score and score report.`,
      link: "/account/testing",
    });
  } catch (err) {
    console.error("exam result notification skipped:", err);
  }

  revalidatePath("/admin/testing");
  revalidatePath(`/admin/testing/${id}`);
  revalidatePath("/account/testing");
  return { ok: true };
}
