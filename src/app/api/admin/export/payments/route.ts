// ABCAC — Payments CSV export (Admin → Reports → "Payments CSV").
//
// WHY THIS FILE FILTERS
// ─────────────────────
// This CSV is a finance document: it is opened in a spreadsheet and the Amount
// column is summed. It used to emit every row of `payments` with no marker of
// any kind, so the seeded `cs_demo_*` fabrications were part of that sum —
// the same invented money the admin console was reporting as revenue.
//
// So the DEFAULT export is real money only, decided by the one shared
// predicate in src/lib/figures.ts (`isRealPayment`) that every other read site
// uses. `?include=all` returns everything, which is how staff find the rows
// that need cleaning up; the `Source` column says which bucket each row is in
// either way, so an exported file is self-describing once it leaves here.
//
// Deleting the fabricated rows is the owner's decision, not this route's: it
// excludes them from the total and shows them on request, and changes nothing.

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { paymentProvenance, type PaymentFigureRow } from "@/lib/figures";

export const runtime = "nodejs";

/** How each provenance bucket is named in the CSV's `Source` column. */
const SOURCE_LABEL = {
  stripe: "stripe",
  fabricated: "fabricated-demo",
  unidentified: "no-stripe-reference",
} as const;

function escCsv(val: string | null | undefined): string {
  let s = val ?? "";
  // Neutralize spreadsheet formula injection: a leading =, +, -, @, tab, or CR
  // can be interpreted as a formula by Excel/Sheets when the admin opens the CSV.
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(escCsv).join(",")).join("\n");
}

interface PaymentExportRow extends PaymentFigureRow {
  created_at: string | null;
  product_name: string | null;
  amount_cents: number | null;
  currency: string | null;
  status: string | null;
  slug: string | null;
  member_id: string | null;
}

export async function GET(request: Request) {
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return new Response("Forbidden", { status: 403 });

  const { data: profile } = await sb
    .from("profiles")
    .select("portal_role")
    .eq("id", user.id)
    .maybeSingle();
  if (!profile || !isAdminRole(profile.portal_role)) {
    return new Response("Forbidden", { status: 403 });
  }

  // `?include=all` keeps the excluded rows in, for the cleanup pass. Anything
  // else — including no query string at all — is the real-money export. It is
  // reached only past the two 403s above, so it widens nothing for a member or
  // for the limited-staff tier (`isAdminRole` is admin/superadmin only).
  let includeAll = false;
  try {
    includeAll = new URL(request.url).searchParams.get("include") === "all";
  } catch {
    includeAll = false;
  }

  const { data } = await sb
    .from("payments")
    .select(
      "created_at,product_name,amount_cents,currency,status,slug,member_id,stripe_session_id,stripe_payment_intent,stripe_charge_id,stripe_event_id",
    )
    .order("created_at", { ascending: false });

  const rows = (data ?? []) as PaymentExportRow[];

  const header = ["Date", "Product", "Amount", "Currency", "Status", "Slug", "Source", "Member"];
  const body: string[][] = [];
  for (const p of rows) {
    const provenance = paymentProvenance(p);
    if (!includeAll && provenance !== "stripe") continue;
    const dollars = p.amount_cents != null ? (p.amount_cents / 100).toFixed(2) : "";
    body.push([
      p.created_at ? p.created_at.slice(0, 10) : "",
      p.product_name ?? "",
      dollars,
      p.currency ?? "",
      p.status ?? "",
      p.slug ?? "",
      SOURCE_LABEL[provenance],
      // Just the fact, not the identity: the orphaned rows are the ones finance
      // has to match to a member by hand.
      p.member_id ? "linked" : "unlinked",
    ]);
  }

  const csv = toCsv([header, ...body]);
  const today = new Date().toISOString().slice(0, 10);
  const suffix = includeAll ? "-all" : "";

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="abcac-payments${suffix}-${today}.csv"`,
    },
  });
}
