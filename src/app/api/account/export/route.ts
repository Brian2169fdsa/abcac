// GET /api/account/export — the old address of "Download my data (JSON)".
//
// Kept so existing bookmarks and links keep working, but it no longer has its
// own queries: it returns exactly the allow-listed export served at
// /account/export. What is in the file (and which staff-only columns are left
// out) is defined once, in src/app/(portal)/account/export/member-export.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { buildMemberExport } from "@/app/(portal)/account/export/member-export";

export async function GET(): Promise<Response> {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = await buildMemberExport(supabase, user.id);
  const dateLabel = payload.exported_at.slice(0, 10); // YYYY-MM-DD

  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="abcac-my-data-${dateLabel}.json"`,
      // Personal data: never store a copy in a shared or browser cache.
      "Cache-Control": "private, no-store",
    },
  });
}
