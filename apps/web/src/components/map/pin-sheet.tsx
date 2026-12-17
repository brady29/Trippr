"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { sheetSnap, type SheetState } from "@/lib/map-features";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The pin card on a phone: a sheet along the bottom of the screen over the map, which a swipe up opens to the whole
 * activity (comments and all) and a swipe down puts back or closes. The handle is a button too, so the keyboard
 * and screen readers get the same two sizes; Escape closes it.
 */
export function PinSheet({ state, onState, onClose, label, children }: { state: SheetState; onState(next: SheetState): void; onClose(): void; label: string; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const [dy, setDy] = useState(0);
  // A drag ends in a click on the handle as well; that click must not toggle the sheet a second time.
  const dragged = useRef(false);
  const handlers = useRef({ onState, onClose, state });
  handlers.current = { onState, onClose, state };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handlers.current.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const end = () => {
    const d = drag.current;
    drag.current = null;
    setDy(0);
    if (!d) return;
    const v = d.dy / Math.max(1, performance.now() - d.t);
    const next = sheetSnap(handlers.current.state, d.dy, Math.abs(d.dy) > 10 ? v : 0);
    if (next === "closed") handlers.current.onClose();
    else if (next !== handlers.current.state) handlers.current.onState(next);
  };

  return (
    <div
      ref={panel}
      role="region"
      aria-label={label}
      data-testid="pin-sheet"
      data-state={state}
      className={`fixed inset-x-0 bottom-0 z-40 flex flex-col rounded-t-2xl border-t border-line bg-paper shadow-[0_-8px_30px_rgb(0_0_0/0.18)] ${
        state === "full" ? "h-[calc(100dvh-3.5rem)]" : "max-h-[55dvh]"
      }`}
      style={{
        transform: dy ? `translateY(${Math.max(dy, state === "full" ? 0 : -120)}px)` : undefined,
        transition: drag.current || reducedMotion() ? "none" : "transform 220ms cubic-bezier(0.2, 0.9, 0.3, 1)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <button
        type="button"
        className="flex w-full shrink-0 touch-none justify-center py-2.5"
        aria-label={state === "full" ? "Show less" : "Show the whole card"}
        aria-expanded={state === "full"}
        data-testid="pin-sheet-handle"
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          onState(state === "full" ? "peek" : "full");
        }}
        onPointerDown={(e) => {
          drag.current = { y: e.clientY, t: performance.now(), dy: 0 };
          dragged.current = false;
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          d.dy = e.clientY - d.y;
          setDy(d.dy);
        }}
        onPointerUp={(e) => {
          // A tap is a click (handled above); only a real drag snaps.
          if (drag.current && Math.abs(drag.current.dy) > 10) {
            e.preventDefault();
            dragged.current = true;
            end();
          } else {
            drag.current = null;
            setDy(0);
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDy(0);
        }}
      >
        <span className="h-1.5 w-10 rounded-full bg-line" aria-hidden />
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">{children}</div>
    </div>
  );
}
