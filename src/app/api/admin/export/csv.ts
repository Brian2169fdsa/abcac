// ABCAC — shared CSV writing for the staff exports (members, expiring, payments).
//
// One place for the escaping rules so the three files cannot drift:
//   • A cell that starts with = + - @ (or a tab / carriage return) is prefixed
//     with a single quote, so Excel and Google Sheets show it as text instead
//     of running it as a formula. The quote is visible in the cell; that is the
//     intended, safe result for data members typed themselves.
//   • A cell containing a comma, a double quote or a line break is wrapped in
//     double quotes, with inner quotes doubled (RFC 4180).
//   • The file starts with a UTF-8 byte-order mark so Excel reads accented
//     names (José, Peña) correctly instead of as garbled characters.

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";

const UTF8_BOM = "﻿";

export function escCsv(val: string | number | null | undefined): string {
  let s = val == null ? "" : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((row) => row.map(escCsv).join(",")).join("\n");
}

/** A downloadable CSV response. `name` is the file name without the extension. */
export function csvResponse(name: string, rows: (string | number | null | undefined)[][]): Response {
  return new Response(UTF8_BOM + toCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * The signed-in staff member's Supabase client, or a 403 response for anyone
 * else. Every export route starts with this.
 */
export async function staffClientOrForbidden(): Promise<
  { ok: true; sb: ReturnType<typeof createSupabaseServerClient> } | { ok: false; response: Response }
> {
  const sb = createSupabaseServerClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return { ok: false, response: new Response("Forbidden", { status: 403 }) };
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  if (!profile || !isAdminRole(profile.portal_role)) {
    return { ok: false, response: new Response("Forbidden", { status: 403 }) };
  }
  return { ok: true, sb };
}
