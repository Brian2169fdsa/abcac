export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  countHiddenMemberPayments,
  memberVisiblePayments,
} from "@/lib/member-payment-visibility";
import { logAndMask } from "@/lib/member-safe-error";
// A route module may export only its handlers and Next's own config fields, so
// the member-facing copy lives beside them in src/lib/account-export.ts.
import { EXPORT_UNAVAILABLE_CODE, EXPORT_UNAVAILABLE_MESSAGE } from "@/lib/account-export";

export async function GET(): Promise<Response> {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return new Response("Unauthorized", { status: 401 });
  }

  const [
    { data: profile, error: profileError },
    { data: certifications, error: certificationsError },
    { data: ceu_records, error: ceuRecordsError },
    { data: documents, error: documentsError },
    { data: applications, error: applicationsError },
    { data: payments, error: paymentsError },
    { data: invoices, error: invoicesError },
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

  // ── A FAILED READ IS NEVER EXPORTED AS AN EMPTY SECTION ────────────────────
  //
  // This route used to destructure `data` only. A read that failed therefore
  // became `certifications: []` in a file named abcac-my-data-<date>.json — the
  // one copy of their record a member forwards to an employer or to another
  // certification board. Nothing in the file said anything was missing, so
  // "ABCAC holds no credential for me" and "ABCAC could not be asked" looked
  // identical, and the member had no way to know which they were sending on.
  //
  // So the download is REFUSED when any section could not be read, rather than
  // produced with a note beside the hole:
  //
  //   * `[]` and `null` are indistinguishable from "empty" to any consumer that
  //     reads the JSON rather than the prose next to it, and once the file is
  //     attached to an email it is read by people who never saw this portal;
  //   * a note can state a KNOWN omission but not an unknown one. The
  //     payments_excluded_* keys below (#205) publish an exact count of rows
  //     ABCAC has decided are not real payments — a quantity we know. A failed
  //     read has no honest count, so there is nothing truthful to publish;
  //   * no file is unambiguous and recoverable: the member reads one plain
  //     sentence and tries again, and a transient failure clears.
  //
  // The refusal carries its own filename, so even a browser that saves the
  // body (the Download control is a plain `<a download>`) cannot leave an
  // "abcac-my-data" file on disk that is not the member's data.
  const sections: { key: string; error: unknown }[] = [
    { key: "profile", error: profileError },
    { key: "certifications", error: certificationsError },
    { key: "ceu_records", error: ceuRecordsError },
    { key: "documents", error: documentsError },
    { key: "applications", error: applicationsError },
    { key: "payments", error: paymentsError },
    { key: "invoices", error: invoicesError },
  ];
  const unavailable = sections.filter((section) => section.error);
  if (unavailable.length > 0) {
    // Every real reason reaches the server log, one line per failed section;
    // `logAndMask` hands back only the sentence the member reads, so the
    // provider text cannot escape into the body below.
    const message = unavailable
      .map((section) =>
        logAndMask(`api/account/export:${section.key}`, section.error, EXPORT_UNAVAILABLE_MESSAGE),
      )
      .at(0) ?? EXPORT_UNAVAILABLE_MESSAGE;
    return new Response(
      JSON.stringify(
        {
          error: EXPORT_UNAVAILABLE_CODE,
          message,
          // Named so the member can tell ABCAC which part failed. Section keys
          // only — never a column, a table message or a provider code.
          sections_unavailable: unavailable.map((section) => section.key),
          exported_at: null,
        },
        null,
        2,
      ),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition":
            `attachment; filename="abcac-my-data-UNAVAILABLE-${dateLabel}.json"`,
        },
      },
    );
  }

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
