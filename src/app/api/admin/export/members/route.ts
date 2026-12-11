import { businessDate, businessToday, fetchAllPages } from "@/lib/admin-reports";
import { csvResponse, staffClientOrForbidden } from "../csv";

export const runtime = "nodejs";

// Members CSV: one row per profile, newest first. Escaping (including the
// formula guard) lives in ../csv.ts. "Joined" is the Arizona calendar date.

interface MemberRow {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  cert_status: string | null;
  account_status: string | null;
  portal_role: string | null;
  created_at: string | null;
}

export async function GET() {
  const staff = await staffClientOrForbidden();
  if (!staff.ok) return staff.response;
  const sb = staff.sb;

  // Read in pages: a single request returns at most 1,000 rows.
  const { rows, error } = await fetchAllPages<MemberRow>((from, to) =>
    sb
      .from("profiles")
      .select("first_name,last_name,email,phone,cert_status,account_status,portal_role,created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );
  // Never hand staff a short file that looks complete.
  if (error) return new Response(`The members export could not be created: ${error}`, { status: 500 });

  const header = ["First Name", "Last Name", "Email", "Phone", "Cert Status", "Account Status", "Role", "Joined"];
  const body = rows.map((p) => [
    p.first_name ?? "",
    p.last_name ?? "",
    p.email ?? "",
    p.phone ?? "",
    p.cert_status ?? "",
    p.account_status ?? "",
    p.portal_role ?? "",
    businessDate(p.created_at) ?? "",
  ]);

  return csvResponse(`abcac-members-${businessToday()}`, [header, ...body]);
}
