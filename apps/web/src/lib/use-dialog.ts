"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard rules of a window over the page: it takes the focus, Tab stays inside,
 * Escape closes it, and the focus goes back to where it was.
 */
export function useDialog(open: boolean, container: RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const dialog = container.current;
    if (!open || !dialog) return;
    const before = document.activeElement as HTMLElement | null;
    dialog.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      // A window opened over this one answers first.
      const windows = document.querySelectorAll(':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]');
      if (windows.length && windows[windows.length - 1] !== dialog) return;
      if (event.key === "Escape") {
        event.preventDefault();
        // The page also listens to Escape: it would close the note behind.
        event.stopImmediatePropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const inside = dialog.contains(document.activeElement) && document.activeElement !== dialog;
      if (event.shiftKey ? !inside || document.activeElement === first : !inside || document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [container, open]);
}
