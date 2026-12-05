"use client";

import { useEffect, useRef, type RefObject } from "react";

/** The dialogs and drawers open now, the newest last. */
const OPEN: object[] = [];

const FOCUSABLE ='a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard behaviour for a dialog or drawer: focus moves into it when it
 * opens, Tab and Shift+Tab stay inside, Escape closes it, and focus goes back
 * to whatever had it before (the button that opened it).
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, onClose: () => void, initial?: RefObject<HTMLElement | null>) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = ref.current;
    (initial?.current ?? root)?.focus();
    // A question asked from inside a drawer puts one dialog on another. Only the one on top answers the keyboard:
    // otherwise Escape closes both, and the drawer underneath pulls Tab back into itself.
    const me = {};
    OPEN.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (OPEN[OPEN.length - 1] !== me) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== "Tab" || !root) return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !root.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !root.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const at = OPEN.indexOf(me);
      if (at >= 0) OPEN.splice(at, 1);
      // Back to the button that opened it, if it's still on the page.
      if (before && document.contains(before)) before.focus();
    };
  }, [ref, initial]);
}
