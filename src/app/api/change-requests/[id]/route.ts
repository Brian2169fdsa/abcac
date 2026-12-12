export const runtime = "nodejs";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isAdminRole, isStaffRole } from "@/lib/auth/roles";
import { getRequest, resolveCaller, updateRequest } from "@/lib/change-requests-server";

/**
 * /api/change-requests/[id] — one request with its thread, and triaging it.
 *
 * The split in who may do what is the same split migration 073 enforces in the
 * database: the requester and any staff member may READ a request; only an
 * admin may change its status, priority, category or decision.
 */

interface RouteContext {
  params: { id: string };
}

/** GET — the request and every message on it. Requester or staff only. */
export async function GET(_req: Request, { params }: RouteContext): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });

  const result = await getRequest(sb, params.id);
  if (!result.ok) return Response.json({ error: result.error }, { status: 500 });
  if (!result.request) return Response.json({ error: "not_found" }, { status: 404 });

  const isRequester = result.request.requester_id === caller.userId;
  if (!isRequester && !isStaffRole(caller.role)) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  return Response.json({ request: result.request, messages: result.messages });
}

/**
 * PATCH — the decision. Admin only.
 *
 * Limited staff are refused here rather than quietly returning no rows: the
 * admin-only UPDATE policy means a staff session's update would affect nothing
 * and read to them as a save that did not stick.
 */
export async function PATCH(req: Request, { params }: RouteContext): Promise<Response> {
  const sb = createSupabaseServerClient();
  const caller = await resolveCaller(sb);
  if (!caller) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isAdminRole(caller.role)) return Response.json({ error: "forbidden" }, { status: 403 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "We could not read that change. Please try again." }, { status: 400 });
  }

  const patch = (body ?? {}) as Record<string, unknown>;
  const decisionNote = patch.decision_note ?? patch.decisionNote;

  const result = await updateRequest(sb, params.id, {
    status: typeof patch.status === "string" ? patch.status : undefined,
    priority: typeof patch.priority === "string" ? patch.priority : undefined,
    category: typeof patch.category === "string" ? patch.category : undefined,
    decisionNote: typeof decisionNote === "string" ? decisionNote : undefined,
    // Stamped from the session, never from the body: the record of who decided
    // has to be the account that sent the request.
    decidedBy: caller.userId,
  });
  // A rejected value (an unknown status) is the sender's mistake; a failed
  // query is ours.
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.invalid ? 400 : 500 });
  }

  return Response.json({ request: result.request });
}
