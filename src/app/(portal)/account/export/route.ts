// GET /account/export — "Download my data (JSON)" on Profile & Settings.
//
// The complete member export. What is in the file (and what is deliberately
// left out) is defined in ./member-export.ts. Reads go through the member's
// own cookie-bound client, so row-level security applies to every query.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { buildMemberExport } from "./member-export";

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
