"use client";

import { useEffect, type RefObject } from "react";

const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Modal behaviour for an off-canvas drawer (the member-portal and admin menus
 * on a phone), matching the public site's mobile menu:
 *  - focus moves into the drawer when it opens,
 *  - Tab and Shift+Tab stay inside it,
 *  - Escape closes it,
 *  - focus goes back to the control that opened it,
 *  - the page behind does not scroll,
 *  - it closes itself if the window grows past `desktopQuery` (the drawer is a
 *    plain sidebar there and must not stay "modal").
 */
export function useDrawerDialog(open: boolean, onClose: () => void, panelRef: RefObject<HTMLElement>, desktopQuery: string) {
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const items = () => (panel ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null) : []);
    // The drawer becomes visible in this same commit; focus on the next frame so
    // the browser does not refuse to focus a still-hidden element.
    const raf = requestAnimationFrame(() => items()[0]?.focus());

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const list = items();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const mq = window.matchMedia(desktopQuery);
    const onChange = () => mq.matches && onClose();
    onChange();
    mq.addEventListener("change", onChange);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      mq.removeEventListener("change", onChange);
      // Only when the drawer was closed with focus still inside it (Escape, the
      // close button). After following a link, focus belongs to the new page.
      if (opener && opener.isConnected && (!document.activeElement || document.activeElement === document.body || panel?.contains(document.activeElement))) opener.focus();
    };
    // onClose is recreated on every render of the shells; the effect must follow `open` only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
