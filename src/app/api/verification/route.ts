import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email";
import { verificationReceivedEmail } from "@/lib/email-templates";
import { checkRateLimit, getClientIp } from "@/lib/public-rate-limit";
import { dispatch } from "@/lib/automation/dispatch";

export const runtime = "nodejs";

// PUBLIC (no-login) verification-request submit endpoint.
// A third party (employer, board, agency) asks ABCAC to confirm a counselor's
// certification. We validate the input, insert a verification_requests row via
// the service-role client (RLS: anon has no INSERT policy — service role only),
// mark it source='public', and email the requester a best-effort confirmation.
export async function POST(req: Request) {
  // Per-IP abuse protection (in-memory v1; see public-rate-limit.ts).
  const ip = getClientIp(req);
  const rl = checkRateLimit("verification", ip);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  let body: {
    requesterName?: string;
    requesterEmail?: string;
    organization?: string;
    subjectName?: string;
    subjectCertNumber?: string;
    reason?: string;
    company_website?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // Honeypot: real forms never send `company_website`. Bots that auto-fill
  // hidden fields do — silently succeed without doing any work.
  if (body?.company_website) {
    return NextResponse.json({ ok: true });
  }

  const requesterName = (body.requesterName ?? "").trim();
  const requesterEmail = (body.requesterEmail ?? "").trim();
  const organization = (body.organization ?? "").trim();
  const subjectName = (body.subjectName ?? "").trim();
  const subjectCertNumber = (body.subjectCertNumber ?? "").trim();
  const reason = (body.reason ?? "").trim();

  // Required: requester name + email, a reason, and SOMETHING to verify
  // (either the counselor's name or their certification number).
  if (!requesterName || !requesterEmail || !reason) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  if (!subjectName && !subjectCertNumber) {
    return NextResponse.json({ error: "missing_subject" }, { status: 400 });
  }
  // Basic email shape + length guards (defensive — public endpoint).
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(requesterEmail) || requesterEmail.length > 320) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  if (
    requesterName.length > 200 ||
    organization.length > 200 ||
    subjectName.length > 200 ||
    subjectCertNumber.length > 100 ||
    reason.length > 4000
  ) {
    return NextResponse.json({ error: "too_long" }, { status: 400 });
  }

  // Insert via the service-role client (bypasses RLS; anon has no INSERT policy).
  let verificationId: string | null = null;
  try {
    const admin = createSupabaseAdminClient();
    const purpose = reason;
    const { data: inserted, error } = await admin
      .from("verification_requests")
      .insert({
        member_id: null,
        source: "public",
        requester_name: requesterName,
        requester_email: requesterEmail,
        organization: organization || null,
        subject_name: subjectName || null,
        subject_cert_number: subjectCertNumber || null,
        // Map onto the existing NOT NULL portal columns so legacy admin views and
        // triggers keep working: recipient_* = the requester, purpose = reason.
        recipient_name: requesterName,
        recipient_email: requesterEmail,
        purpose,
        notes: reason,
        status: "pending",
      })
      .select("id")
      .maybeSingle();
    if (error) throw error;
    verificationId = (inserted as { id?: string } | null)?.id ?? null;
  } catch (err) {
    console.error("verification insert failed:", err);
    return NextResponse.json({ error: "unavailable" }, { status: 502 });
  }

  // Hand the new request to the automation engine. Inert unless the
  // `credential_verification` workflow is enabled in the Automation console; when
  // on, a clean cert-number match auto-confirms (everything else escalates).
  // Best-effort: a dispatch failure must never break the public submission.
  if (verificationId) {
    try {
      await dispatch({
        workflow: "credential_verification",
        entityType: "verification_request",
        entityId: verificationId,
      });
    } catch (err) {
      console.error("verification dispatch failed:", err);
    }
  }

  // Best-effort confirmation email to the requester — shared template, sent
  // through the delivery wrapper (clean no-op without RESEND_API_KEY). The
  // request is already persisted, so a failed send never fails the submission.
  await sendEmail({
    to: requesterEmail,
    ...verificationReceivedEmail({
      requesterName,
      subject: subjectName || subjectCertNumber || "",
      certNumber: subjectCertNumber,
      organization,
    }),
  });

  return NextResponse.json({ ok: true });
}
