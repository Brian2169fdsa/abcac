export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/assistant/rate-limit";
import { isAdminRole } from "@/lib/auth/roles";
import { addMessage, getRequest, resolveCaller } from "@/lib/change-requests-server";
import { validateReply } from "@/lib/change-requests";

interface RouteContext {
  params: { id: string };
}

/**
 * POST /api/change-requests/[id]/messages — add to the thread.
 *
 * THE ROLE IS DECIDED HERE, NOT SENT. 'owner' is ABCAC's written answer — the
 * thing the requester is waiting for — so it is derived from the caller's
 * account: an admin posts as 'owner', the person who raised the request posts
 * as 'requester', and nothing in the body can change that. The RLS policy in
 * migration 073 refuses a requester's 'owner' row as well; relying on that
 * alone would mean the only thing standing between a staff member and a forged
 * answer from ABCAC is a policy nobody reads on the way past.
 */
export async function POST(req: Request, { params }: RouteContext): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });

  const limit = checkRateLimit(`change-request-write:${caller.userId}`);
  if (!limit.ok) {
    return Response.json(
      {
        error: "You're replying too quickly. Wait a moment and try again.",
        retryAfter: limit.retryAfter,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "We could not read that reply. Please try again." }, { status: 400 });
  }

  const reply = validateReply(body);
  if (!reply.ok) return Response.json({ error: reply.error }, { status: 400 });

  // Load the request first: the thread's own table says nothing about who
  // raised it, and that is what decides the role this message is written with.
  const existing = await getRequest(sb, params.id);
  if (!existing.ok) return Response.json({ error: existing.error }, { status: 500 });
  if (!existing.request) return Response.json({ error: "not_found" }, { status: 404 });

  const isAdmin = isAdminRole(caller.role);
  const isRequester = existing.request.requester_id === caller.userId;
  if (!isAdmin && !isRequester) {
    // Limited staff may READ anybody's request but may not speak on it.
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  // Being the requester wins over being an admin: an admin adding to a request
  // they raised themselves is still the requester talking, and a thread where
  // somebody answers themselves as ABCAC would read as a decision nobody made.
  const result = await addMessage(sb, {
    requestId: params.id,
    userId: caller.userId,
    authorName: caller.name,
    authorRole: isRequester ? "requester" : "owner",
    body: reply.body,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 500 });

  return Response.json({ message: result.message });
}
