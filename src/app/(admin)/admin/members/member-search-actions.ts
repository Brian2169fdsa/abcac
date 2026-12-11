"use server";

import { createSupabaseServerClient, createSupabaseAdminClient } from "@/lib/supabase/server";
import { isAdminRole } from "@/lib/auth/roles";

// Member lookup for staff pickers (e.g. "Issue a certification" on the member
// directory). Replaces shipping every profile to the browser in a <select>.
// Read-only; same gate as the other member actions: the caller's portal_role is
// re-read from the cookie session and checked with isAdminRole before the
// service-role client is used.

type MemberSearchResult =
  | { ok: true; members: { id: string; label: string }[] }
  | { ok: false; error: string; message?: string };

const SEARCH_LIMIT = 20;

/**
 * Find members by name or email. ADMIN-GATED, at most 20 rows. Every word must
 * match the first name, last name or email; characters that have meaning in a
 * PostgREST `or=(…)` filter or a LIKE pattern are dropped, so the input can
 * only ever be matched as text.
 */
export async function searchMembers(query: string): Promise<MemberSearchResult> {
  if (typeof query !== "string") return { ok: false, error: "bad_request" };
  const terms = query
    .slice(0, 100)
    .split(/\s+/)
    .map((t) => t.replace(/[%_,()*\\"':]/g, ""))
    .filter(Boolean)
    .slice(0, 5);
  if (terms.join("").length < 2) {
    return { ok: false, error: "query_too_short", message: "Type at least 2 characters of a name or email." };
  }

  const sb = createSupabaseServerClient();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { ok: false, error: "unauthorized" };
  const { data: profile } = await sb.from("profiles").select("portal_role").eq("id", user.id).maybeSingle();
  if (!isAdminRole(profile?.portal_role)) return { ok: false, error: "forbidden" };

  const admin = createSupabaseAdminClient();
  let q = admin.from("profiles").select("id,first_name,last_name,email");
  for (const term of terms) {
    q = q.or(`first_name.ilike.%${term}%,last_name.ilike.%${term}%,email.ilike.%${term}%`);
  }
  const { data, error } = await q.order("last_name", { ascending: true }).limit(SEARCH_LIMIT);
  if (error) return { ok: false, error: error.message };

  const members = ((data ?? []) as Array<Record<string, string | null>>).map((p) => ({
    id: p.id as string,
    label: [[p.first_name, p.last_name].filter(Boolean).join(" ") || null, p.email ? `(${p.email})` : null]
      .filter(Boolean)
      .join(" "),
  }));
  return { ok: true, members };
}
