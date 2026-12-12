"use client";

import { createContext, useContext } from "react";

/**
 * Whether the signed-in staff member may CHANGE things, not just read them.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 * The `staff` tier (migration 059) may open the admin console and read the
 * queues, but holds SELECT-only RLS policies. Without this context the console
 * still drew every write control for them, and the two ways those writes fail
 * are both bad:
 *
 *   • UPDATE — RLS matches zero rows and PostgREST returns no error at all, so
 *     `if (error)` never fires and the control reports success. A staff user
 *     clicking "Approve" on an account saw nothing happen and no explanation.
 *     Silent, and on the approval queue actively misleading.
 *   • INSERT — refused with a 403 whose body is raw Postgres text
 *     ("new row violates row-level security policy for table ..."), which the
 *     handlers used to interpolate straight onto the screen.
 *
 * The database was always the real boundary and still is; this is the UI
 * telling the truth about it. Controls a role cannot use are not drawn.
 *
 * DEFAULT IS `true` on purpose. A component rendered outside the provider keeps
 * its previous behaviour rather than silently losing its controls, so a missing
 * provider can never disable the console for a real admin. The provider in the
 * admin layout is what narrows this for the staff tier.
 */
const CanWriteContext = createContext(true);

/** Supplies the viewer's write capability to the admin client components. */
export function AdminCapabilitiesProvider({
  canWrite,
  children,
}: {
  canWrite: boolean;
  children: React.ReactNode;
}) {
  return <CanWriteContext.Provider value={canWrite}>{children}</CanWriteContext.Provider>;
}

/**
 * True when the viewer may make changes (admin or superadmin). Read it in a
 * WRAPPER around a control, never as an early return inside one — a wrapper
 * calls this one hook unconditionally and then mounts the control or doesn't,
 * so the control's own hook order is never affected.
 */
export function useCanWrite(): boolean {
  return useContext(CanWriteContext);
}

/**
 * Shown in place of a control the viewer's role cannot use. Deliberately plain
 * and non-alarming: read-only access is a legitimate state, not an error.
 */
export function ReadOnlyNotice({ action }: { action?: string }) {
  return (
    <p className="text-xs leading-5 text-muted">
      {action ? `${action} is not available with your access.` : "Read-only — your access level cannot change this."}
    </p>
  );
}
