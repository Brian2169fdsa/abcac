"use client";

/**
 * Mounts "Request a change" on the PUBLIC site — but only for a viewer the
 * server says may actually file one.
 *
 * WHY THE CHECK IS A FETCH AND NOT A ROLE TEST
 *   The portal and the admin console already know who is looking: their
 *   layouts are `dynamic = "force-dynamic"` and read `portal_role` before they
 *   render, so they gate the widget server-side and this file is not involved.
 *   The public site is the opposite. `src/app/(site)/layout.tsx` is a plain
 *   synchronous component and every marketing page under it is PRERENDERED;
 *   making it async to read a session would turn the whole public site dynamic,
 *   which is a bad trade for a staff convenience.
 *
 *   So the question is asked after the static page has been served, and it is
 *   asked of the one place that already owns the answer:
 *   `GET /api/change-requests?scope=mine&limit=1` returns 200 for somebody who
 *   may file a request, 401 for an anonymous visitor and 403 for a signed-in
 *   member. That is a route handler, so it is dynamic by nature and changes
 *   nothing about page caching. There is deliberately NO copy of the staff rule
 *   in the browser: a client-side role test would be a second definition of
 *   "staff" and a UI hint at best.
 *
 * FAIL CLOSED, AND NEVER FLASH
 *   Anything that is not a 200 — 401, 403, a 500, an offline browser, a
 *   rejected fetch — is "no", and "no" renders nothing. One request per page
 *   load: no retry, no polling. Nothing at all is rendered until the answer is
 *   in, so an anonymous visitor never sees a button appear and vanish.
 */

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";

/**
 * Loaded only once the answer is yes, so the bundle every anonymous visitor
 * downloads does not carry the pop-out. `ssr: false` because there is no
 * session to read during a prerender anyway.
 */
const ChangeRequestWidget = dynamic(
  () => import("@/components/change-request/change-request-widget").then((m) => m.ChangeRequestWidget),
  { ssr: false },
);

/** The cheapest shape of the staff-only list route: "may I?", not "show me". */
export const CHANGE_REQUEST_ELIGIBILITY_URL = "/api/change-requests?scope=mine&limit=1";

export function ChangeRequestWidgetAuto() {
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function ask() {
      try {
        const res = await fetch(CHANGE_REQUEST_ELIGIBILITY_URL, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        // 200 and only 200. 401 anonymous, 403 member, anything else unknown —
        // all of them mean "do not offer it".
        if (!cancelled && res.ok) setAllowed(true);
      } catch {
        // Offline, blocked, aborted. Fail closed and say nothing: a visitor has
        // no use for this and staff can reload.
      }
    }

    void ask();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!allowed) return null;
  return <ChangeRequestWidget />;
}
