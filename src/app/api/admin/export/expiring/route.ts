import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";
import { CERTIFICATION_MEMBER_EMBED } from "@/lib/profile-embed";
import { todayInDisplayZone } from "@/lib/format";

export const runtime = "nodejs";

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

export async function GET() {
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

  // Phoenix calendar dates, not UTC: `toISOString()` is already tomorrow from
  // 5pm local, which would start the 90-day window a day early and drop a
  // credential expiring today out of the export.
  const now = new Date();
  const today = todayInDisplayZone(now);
  const cutoff = todayInDisplayZone(new Date(now.getTime() + 90 * 86_400_000));

  const { data } = await sb
    .from("certifications")
    // certifications gained a second FK into profiles (revoked_by) in migration
    // 062; a bare `profiles(...)` embed then fails the whole query and this
    // export silently downloads a header-only CSV. See src/lib/profile-embed.ts.
    .select(`cert_type,cert_number,expiration_date,${CERTIFICATION_MEMBER_EMBED}`)
    .eq("status", "active")
    .gte("expiration_date", today)
    .lte("expiration_date", cutoff)
    .order("expiration_date", { ascending: true });

  const rows = (data ?? []) as unknown as Array<{
    cert_type: string | null;
    cert_number: string | null;
    expiration_date: string | null;
    profiles: { first_name: string | null; last_name: string | null } | { first_name: string | null; last_name: string | null }[] | null;
  }>;

  const header = ["Member", "Credential", "Number", "Expires"];
  const body = rows.map((c) => {
    const prof = Array.isArray(c.profiles) ? c.profiles[0] : c.profiles;
    const memberName = [prof?.first_name, prof?.last_name]
      .filter(Boolean)
      .join(" ") || "";
    return [
      memberName,
      c.cert_type ?? "",
      c.cert_number ?? "",
      c.expiration_date ?? "",
    ];
  });

  const csv = toCsv([header, ...body]);

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="abcac-expiring-${today}.csv"`,
    },
  });
}
