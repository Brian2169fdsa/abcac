"use client";

import { createContext, useContext } from "react";

/**
 * Whether the signed-in staff member may CHANGE things, not just read them.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 * The `staff` tier (migration 064) may open the admin console and read the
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
 * ─────────────────────────────────────────────────────────────────────────────
 * THE WRITE-GATE RULE FOR THE ADMIN CONSOLE  (stated once; followed everywhere)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * A viewer with `useCanWrite() === false` is never handed a working write
 * control. Which of the two presentations a control gets is decided by ONE
 * question — does the container that holds it also show record data?
 *
 *   NO  → the control is NOT RENDERED, and a one-line <ReadOnlyNotice action>
 *         takes its place. Use the wrapper form: rename the component to
 *         `XControl`, and export an `X` that calls `useCanWrite()` once,
 *         unconditionally, then mounts one or the other. Nothing is lost by
 *         hiding a bare button or an empty form, and the notice still tells the
 *         reader the action exists and why they cannot use it.
 *
 *   YES → the container IS RENDERED and every form control inside it is
 *         disabled, by wrapping that region in <ReadOnlyFieldset action>.
 *         Hiding it would take the record off the screen: the fields of an
 *         inline-editable row, a settings panel, a refundable balance. A
 *         disabled "Refund" button still says a refund is possible.
 *
 * Read-only controls — a filter, a sort, a "copy to clipboard" — stay live in
 * both branches, so the fieldset goes around the write region only, never
 * around the whole page.
 *
 * There is exactly one definition of "may write": `useCanWrite()` above, fed by
 * the provider in the admin layout from `isAdminRole()`. Do not add another.
 * The server actions and RLS are the real boundary; this is the UI not lying
 * about it. `tests/admin-write-gates.test.ts` enumerates every client component
 * that invokes a server action or writes through PostgREST and fails if one of
 * them does not consult the hook, so a NEW unguarded control breaks a test
 * rather than reaching a limited-staff screen.
 */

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

/**
 * The second branch of the rule above: keep the region on screen, switch every
 * form control inside it off.
 *
 * `<fieldset disabled>` is the whole mechanism. The disabled state is inherited
 * by every descendant button, input, select and textarea natively — nothing has
 * to thread a `disabled` prop through the tree, and a control added to the
 * region later is covered the day it is added. `:disabled` matches those
 * descendants too, so the existing `disabled:` Tailwind styling applies and the
 * region reads as switched off rather than merely inert.
 *
 * For a viewer who MAY write this renders its children and nothing else, so an
 * admin's markup and layout are byte-for-byte what they were before the gate.
 *
 * Two things it deliberately does not do: it does not disable links or click
 * handlers on non-form elements (there are none in the gated regions, and a
 * link is a read), and it is not a substitute for the server check.
 */
export function ReadOnlyFieldset({
  action,
  children,
}: {
  action?: string;
  children: React.ReactNode;
}) {
  const canWrite = useCanWrite();
  if (canWrite) return <>{children}</>;
  return (
    // `min-w-0`: a fieldset defaults to `min-width: min-content`, which would
    // stop a wrapped flex or grid child from shrinking the way it did before.
    // It takes no `className` on purpose — styling passed here would vanish for
    // a writer, since a writer gets the children and no wrapper at all.
    <fieldset disabled className="min-w-0">
      <div className="mb-3">
        <ReadOnlyNotice action={action} />
      </div>
      {children}
    </fieldset>
  );
}
