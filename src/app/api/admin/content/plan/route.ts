// ABCAC — run the content planner (admin only).
//
// POST /api/admin/content/plan
//   { "dryRun": false, "horizonDays": 90 }
//
// Fills the calendar for the configured horizon at the configured cadence.
// Safe to call repeatedly: the planner claims each slot by `planned_slot`, so a
// second call creates nothing. The Chunk 2 dashboard calls this from a button;
// the Chunk 5 scheduler will call it on a cron.
//
// Two independent gates, as the build spec requires:
//   1. this handler re-checks the cookie session is staff, and
//   2. the write goes through the user's RLS-bound client, so the
//      admin_all_content_items policy must also pass.
// A non-admin therefore gets nothing even if the first gate were ever bypassed.

import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { runContentPlanner } from "@/lib/content/plan-runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const sb = createSupabaseServerClient();

  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile || !isAdminRole(profile.portal_role)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // An empty body is a normal "just plan it" call, so a parse failure is not
  // an error — only a malformed value is.
  let body: { dryRun?: unknown; horizonDays?: unknown } = {};
  try {
    body = (await req.json()) ?? {};
  } catch {
    body = {};
  }

  let horizonDays: number | undefined;
  if (body.horizonDays !== undefined) {
    const parsed = Number(body.horizonDays);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 730) {
      return NextResponse.json({ error: "invalid_horizon_days" }, { status: 400 });
    }
    horizonDays = parsed;
  }

  try {
    const result = await runContentPlanner(sb, {
      horizonDays,
      dryRun: body.dryRun === true,
      createdBy: user.id,
    });
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    // The planner's own errors already name the failing step; surface the
    // message to staff rather than a bare 500, but never a stack trace.
    const message = error instanceof Error ? error.message : "planner_failed";
    console.error("[content-planner]", message);
    return NextResponse.json({ error: "planner_failed", detail: message }, { status: 500 });
  }
}
