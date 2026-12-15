"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { rubberBand } from "@/lib/rubber-band";

/**
 * Pulse to confirm. Call `pulse()` when a press has taken effect and spread `className` on the control: it gives
 * one beat (see .pulse-a in globals.css). Each call restarts it, even twice in a row.
 *
 *   const confirm = usePulse();
 *   <button className={confirm.className} onClick={() => { vote(); confirm.pulse(); }}>
 */
export function usePulse() {
  const [n, setN] = useState(0);
  const pulse = useCallback(() => setN((x) => x + 1), []);
  return { pulse, className: n === 0 ? "" : n % 2 ? "pulse-a" : "pulse-b" };
}

/**
 * Two icons in one spot that crossfade with a blur when `on` changes (see .swap). Both stay in the page, so the
 * button never changes size as they swap.
 */
export function SwapIcon({ on, onIcon, offIcon, className = "" }: { on: boolean; onIcon: ReactNode; offIcon: ReactNode; className?: string }) {
  return (
    <span className={`swap ${className}`} aria-hidden>
      <span data-off={on ? undefined : ""}>{onIcon}</span>
      <span data-off={on ? "" : undefined}>{offIcon}</span>
    </span>
  );
}

/**
 * A right-hand drawer that a finger can push back off the screen. Dragging it right moves it with the finger and,
 * past a third of its width or with a flick, closes it; dragging it left, past the edge of the screen, stretches on
 * a rubber band and springs back. Touch only: a mouse has the close button and Escape, and a vertical drag is left
 * to scroll the drawer.
 */
export function useSwipeToClose(panel: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    let start: { x: number; y: number; t: number } | null = null;
    let axis: "x" | "y" | null = null;
    let dx = 0;
    const set = (x: number, animate: boolean) => {
      el.style.transition = animate ? "transform 260ms cubic-bezier(0.2, 0.9, 0.3, 1.1)" : "none";
      el.style.transform = x === 0 ? "" : `translateX(${x}px)`;
    };
    // Fields, maps and anything that scrolls sideways keep their own horizontal drags.
    const skip = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return true;
      if (target.closest("input, textarea, select, [data-no-swipe], .maplibregl-map")) return true;
      for (let n: Element | null = target; n && n !== el; n = n.parentElement) {
        const o = getComputedStyle(n).overflowX;
        if ((o === "auto" || o === "scroll") && n.scrollWidth > n.clientWidth) return true;
      }
      return false;
    };
    const down = (e: TouchEvent) => {
      const t = e.touches[0];
      if (e.touches.length !== 1 || !t || skip(e.target)) return;
      start = { x: t.clientX, y: t.clientY, t: performance.now() };
      axis = null;
      dx = 0;
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!start || !t) return;
      const x = t.clientX - start.x;
      const y = t.clientY - start.y;
      if (axis === null) {
        if (Math.max(Math.abs(x), Math.abs(y)) < 10) return;
        axis = Math.abs(x) > Math.abs(y) * 1.2 ? "x" : "y";
      }
      if (axis !== "x") return;
      dx = x;
      // Right: with the finger. Left: past the screen's edge, so it stretches and resists.
      set(x >= 0 ? x : rubberBand(x, el.offsetWidth), false);
    };
    const up = () => {
      if (!start) return;
      const speed = dx / Math.max(1, performance.now() - start.t);
      const wasX = axis === "x";
      start = null;
      if (!wasX) return;
      if (dx > el.offsetWidth / 3 || (dx > 40 && speed > 0.6)) {
        el.style.transition = "transform 200ms ease-in";
        el.style.transform = "translateX(100%)";
        window.setTimeout(() => close.current(), 180);
      } else {
        set(0, true);
      }
    };
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", up);
    return () => {
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", up);
    };
  }, [panel]);
}
