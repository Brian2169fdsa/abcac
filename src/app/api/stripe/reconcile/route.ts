// ABCAC — the payment reconciliation pass, as an endpoint.
//
// Finishes the workflow record behind any recent real payment whose webhook
// run never did (see src/lib/checkout-reconcile.ts for exactly what it will and
// will not write), and reports the second payments that need refunding.
//
// Auth: `Authorization: Bearer $CRON_SECRET`, the same fail-closed contract
// /api/cron/reminders and /api/cron/automation-sweep use. **CRON_SECRET is not
// set in Vercel yet** — until the owner sets it this answers 503 and nothing
// can run, which is why the webhook's own resume (needing no secret and no
// schedule) is the primary fix for a half-finished delivery and this is the
// backstop.
//
// Nothing schedules it yet either. vercel.json deliberately keeps its cron
// count at two — the automation sweep rides along inside the daily reminders
// cron for that reason — so the cheapest wiring is one call from
// /api/cron/reminders rather than a third schedule entry. Both of those files
// are outside this change.
//
// GET, because that is what Vercel Cron sends, and the pass is safe to repeat:
// every write under it is a compare-and-set.

import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { reconcileSettledPayments } from "@/lib/checkout-reconcile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ error: "cron_not_configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    const admin = createSupabaseAdminClient();
    const report = await reconcileSettledPayments(admin);
    return Response.json({ ok: true, ...report });
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : "reconcile_failed" },
      { status: 500 },
    );
  }
}
