import { businessToday, calendarDaysBetween, fetchAllPages } from "@/lib/admin-reports";
import { csvResponse, staffClientOrForbidden } from "../csv";

export const runtime = "nodejs";

// Expiring CSV: active credentials that expire from today through the next 90
// days, soonest first. "Today" is the date in Arizona. Escaping (including the
// formula guard) lives in ../csv.ts. Email and Days left are appended after the
// original four columns so existing spreadsheets keep their column positions.

const WINDOW_DAYS = 90;

type ProfileRef = { first_name: string | null; last_name: string | null; email?: string | null };

interface ExpiringRow {
  cert_type: string | null;
  cert_number: string | null;
  expiration_date: string | null;
  profiles: ProfileRef | ProfileRef[] | null;
}

export async function GET() {
  const staff = await staffClientOrForbidden();
  if (!staff.ok) return staff.response;
  const sb = staff.sb;

  const today = businessToday();
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) + WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);

  const { rows, error } = await fetchAllPages<ExpiringRow>((from, to) =>
    sb
      .from("certifications")
      .select("cert_type,cert_number,expiration_date,profiles(first_name,last_name,email)")
      .eq("status", "active")
      .gte("expiration_date", today)
      .lte("expiration_date", cutoff)
      .order("expiration_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) return new Response(`The expiring-credentials export could not be created: ${error}`, { status: 500 });

  const header = ["Member", "Credential", "Number", "Expires", "Email", "Days left"];
  const body = rows.map((c) => {
    const prof = Array.isArray(c.profiles) ? c.profiles[0] : c.profiles;
    const memberName = [prof?.first_name, prof?.last_name].filter(Boolean).join(" ") || "";
    return [
      memberName,
      c.cert_type ?? "",
      c.cert_number ?? "",
      c.expiration_date ?? "",
      prof?.email ?? "",
      c.expiration_date ? String(calendarDaysBetween(today, c.expiration_date.slice(0, 10))) : "",
    ];
  });

  return csvResponse(`abcac-expiring-${today}`, [header, ...body]);
}
