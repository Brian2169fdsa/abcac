export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  countHiddenMemberPayments,
  memberVisiblePayments,
} from "@/lib/member-payment-visibility";

export async function GET(): Promise<Response> {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return new Response("Unauthorized", { status: 401 });
  }

  const [
    { data: profile },
    { data: certifications },
    { data: ceu_records },
    { data: documents },
    { data: applications },
    { data: payments },
    { data: invoices },
  ] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    supabase.from("certifications").select("*").eq("member_id", user.id),
    supabase.from("ceu_records").select("*").eq("member_id", user.id),
    supabase.from("documents").select("*").eq("member_id", user.id),
    supabase.from("applications").select("*").eq("member_id", user.id),
    supabase.from("payments").select("*").eq("member_id", user.id),
    supabase.from("invoices").select("*").eq("member_id", user.id),
  ]);

  const exportedAt = new Date().toISOString();
  const dateLabel = exportedAt.slice(0, 10); // YYYY-MM-DD

  // `payments` holds seeded fabrications the owner has chosen to keep in the
  // table (src/lib/member-payment-visibility.ts), so this file would otherwise
  // hand the member a record of money they never paid — and this one is the
  // copy they may forward to an employer or another board.
  //
  // But an export is the member's own record of their data, and silently
  // dropping rows from it is not the same act as leaving them off a summary
  // screen: on a screen the member can ask why a number looks wrong, whereas a
  // file that quietly disagrees with ABCAC's table gives them nothing to ask
  // about. So the export omits the rows AND accounts for the omission, with
  // stable keys that are present whether or not anything was held back.
  const paymentRows = payments ?? [];
  const payload = {
    exported_at: exportedAt,
    profile: profile ?? null,
    certifications: certifications ?? [],
    ceu_records: ceu_records ?? [],
    documents: documents ?? [],
    applications: applications ?? [],
    payments: memberVisiblePayments(paymentRows),
    payments_excluded_count: countHiddenMemberPayments(paymentRows),
    payments_excluded_note:
      "Payment records held against this account that cannot be matched to a "
      + "transaction at ABCAC's payment processor are counted in "
      + "payments_excluded_count and are not listed under payments above. "
      + "Contact ABCAC if your own records show a payment that is missing here.",
    invoices: invoices ?? [],
  };

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="abcac-my-data-${dateLabel}.json"`,
    },
  });
}
