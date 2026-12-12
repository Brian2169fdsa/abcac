export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/assistant/rate-limit";
import { isAdminRole, isStaffRole } from "@/lib/auth/roles";
import {
  createRequest,
  listRequests,
  resolveCaller,
  type TranscriptTurn,
} from "@/lib/change-requests-server";
import { parseTriage, validateDraft } from "@/lib/change-requests";

/**
 * /api/change-requests — the list, and filing a new one.
 *
 * Both verbs are staff-only. The queue holds what every member of staff has
 * asked for, which is internal, and a request carries the route it was raised
 * from — including routes a member can never see.
 */

/**
 * GET — the caller's own requests, or the whole queue for an admin.
 *
 * `?scope=all` is a request, not an instruction: limited staff asking for it
 * get their own rows back rather than a 403, because the pop-out sends the same
 * query whoever is signed in and a staff member seeing their own list is the
 * right answer, not an error. RLS would also allow staff to read everything,
 * but reading the whole queue is a triage-console job, so the route is the
 * narrower of the two gates.
 */
export async function GET(req: Request): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isStaffRole(caller.role)) return Response.json({ error: "forbidden" }, { status: 403 });

  const url = new URL(req.url);
  const wantsAll = url.searchParams.get("scope") === "all";
  const scope = wantsAll && isAdminRole(caller.role) ? "all" : "mine";
  const status = url.searchParams.get("status") ?? undefined;
  const limitParam = Number(url.searchParams.get("limit"));

  const result = await listRequests(sb, {
    scope,
    userId: caller.userId,
    status: status ?? undefined,
    limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 500 });

  return Response.json({ requests: result.requests, scope });
}

/** POST — file a request. The body is the draft the pop-out's form holds. */
export async function POST(req: Request): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isStaffRole(caller.role)) return Response.json({ error: "forbidden" }, { status: 403 });

  // A separate bucket from the chat: somebody who talked a request through for
  // ten turns must still be able to send it.
  const limit = checkRateLimit(`change-request-write:${caller.userId}`);
  if (!limit.ok) {
    return Response.json(
      {
        error: "You're sending requests too quickly. Wait a moment and try again.",
        retryAfter: limit.retryAfter,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "We could not read that request. Please try again." }, { status: 400 });
  }

  const draft = validateDraft(body);
  if (!draft.ok) return Response.json({ error: draft.error }, { status: 400 });

  const payload = (body ?? {}) as { triage?: unknown; transcript?: unknown };
  const result = await createRequest(sb, {
    userId: caller.userId,
    draft: draft.value,
    // Whatever the browser posted back as triage is re-parsed, not trusted:
    // it round-tripped through the client and only the known fields are stored.
    triage: parseTriage(payload.triage),
    transcript: Array.isArray(payload.transcript)
      ? (payload.transcript as TranscriptTurn[])
      : [],
    requesterName: caller.name,
    requesterEmail: caller.email,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 500 });

  return Response.json({ request: result.request, transcriptSaved: result.transcriptSaved });
}
