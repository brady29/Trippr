"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { REVEAL_STOP } from "@/lib/reveal-stop";

export interface CarouselStop {
  id: string;
  code: string;
  name: string;
}

const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where card i sits from the one in front, the short way round the loop: 0 in front, -1 left, +1 right. */
export function loopOffset(i: number, active: number, n: number) {
  if (n <= 1) return 0;
  const d = (((i - active) % n) + n) % n;
  return d > n / 2 ? d - n : d;
}

/** How each place round the ring is drawn. Past two either side a card is behind the others and not drawn. */
function place(offset: number) {
  const a = Math.abs(offset);
  if (a === 0) return { x: 0, rotate: 0, scale: 1, opacity: 1, z: 30 };
  const side = Math.sign(offset);
  if (a === 1) return { x: side * 64, rotate: -side * 24, scale: 0.8, opacity: 0.85, z: 20 };
  if (a === 2) return { x: side * 104, rotate: -side * 32, scale: 0.64, opacity: 0.45, z: 10 };
  return { x: side * 120, rotate: -side * 36, scale: 0.5, opacity: 0, z: 0 };
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(t.tagName));

/**
 * The route's stops as cards on a ring: one in front to read and change, its neighbours turned in at the sides,
 * the last one leading back round to the first. Turn it with the arrows, the city row above it, a swipe, the
 * arrow keys, or by clicking a card at the side.
 */
export function StopCarousel({
  stops,
  activeId,
  onActive,
  render,
}: {
  stops: CarouselStop[];
  activeId: string | null;
  onActive: (id: string) => void;
  /** The card for stop i, drawn as an <article>. */
  render: (i: number) => ReactNode;
}) {
  const n = stops.length;
  const found = stops.findIndex((s) => s.id === activeId);
  const active = found >= 0 ? found : 0;
  const step = (d: number) => n && onActive(stops[(((active + d) % n) + n) % n]!.id);

  // A card that goes the long way round (last to first) jumps instead of sweeping across behind the others.
  const last = useRef(new Map<string, number>());
  const jumped = new Set<string>();
  stops.forEach((s, i) => {
    const before = last.current.get(s.id);
    if (before != null && Math.abs(loopOffset(i, active, n) - before) > 1) jumped.add(s.id);
  });
  useEffect(() => {
    last.current = new Map(stops.map((s, i) => [s.id, loopOffset(i, active, n)]));
  });

  // The stage is as tall as the card in front; the ones at the sides are cut to match.
  const front = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = front.current;
    if (!el) return;
    setHeight(el.offsetHeight);
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, n]);

  // Something else on the page (the map, the line, a link to #stop-…) asked for a stop: turn to it.
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (stops.some((s) => s.id === id)) onActive(id);
    };
    window.addEventListener(REVEAL_STOP, on);
    return () => window.removeEventListener(REVEAL_STOP, on);
  }, [stops, onActive]);

  // On a phone the row of cities is wider than the screen: keep the one in front in view.
  const row = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = row.current;
    const chip = el?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!el || !chip) return;
    el.scrollTo({ left: chip.offsetLeft - (el.clientWidth - chip.offsetWidth) / 2, behavior: reduced() ? "auto" : "smooth" });
  }, [active]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const motion = reduced() ? "none" : undefined;

  if (!n) return null;
  const current = stops[active]!;

  const arrow =
    "grid h-10 w-10 shrink-0 place-items-center rounded-full border border-white/20 bg-white/5 text-white transition hover:border-sky hover:bg-sky/20 disabled:opacity-30";

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Stops on this route"
      className="stop-ring"
      data-testid="stop-carousel"
      onKeyDown={(e) => {
        if (typing(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <div className="flex items-center gap-2 px-1 pb-4">
        <button type="button" className={arrow} onClick={() => step(-1)} disabled={n < 2} aria-label="Previous stop" data-testid="carousel-prev">
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M10 3 5 8l5 5" />
          </svg>
        </button>
        {/* The whole route in a row: where you are on it, and a way to any stop in one press. */}
        <ol ref={row} className="relative flex min-w-0 flex-1 items-center justify-center-safe gap-1.5 overflow-x-auto py-1 [scrollbar-width:none]" aria-label="Go to a stop">
          {stops.map((s, i) => (
            <li key={s.id} className="shrink-0">
              <button
                type="button"
                onClick={() => onActive(s.id)}
                aria-current={i === active ? "true" : undefined}
                aria-label={`${i + 1}. ${s.name}`}
                title={s.name}
                className={`rounded-full px-2.5 py-1 font-mono text-xs font-semibold tracking-wider transition ${
                  i === active ? "bg-sky text-on-sky shadow-[0_0_14px_-2px_var(--color-sky)]" : "text-white/60 hover:bg-white/10 hover:text-white"
                }`}
              >
                {s.code}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className={arrow} onClick={() => step(1)} disabled={n < 2} aria-label="Next stop" data-testid="carousel-next">
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="m6 3 5 5-5 5" />
          </svg>
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        {`${current.name}, stop ${active + 1} of ${n}`}
      </p>
      <div
        ref={stage}
        className="relative [perspective:1800px]"
        style={{ height: height ?? undefined, transition: motion ?? "height 450ms cubic-bezier(.2,.7,.2,1)" }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          touch.current = t ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const s = touch.current;
          const t = e.changedTouches[0];
          touch.current = null;
          if (!s || !t) return;
          const dx = t.clientX - s.x;
          const dy = t.clientY - s.y;
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
        }}
      >
        {stops.map((s, i) => {
          const offset = loopOffset(i, active, n);
          const p = place(offset);
          const inFront = offset === 0;
          const far = Math.abs(offset) > 2;
          return (
            <div
              key={s.id}
              ref={inFront ? front : undefined}
              className={`stop-ring-slot absolute left-1/2 top-0 w-[min(100%,42rem)] rounded-[14px] ${inFront ? "is-front" : "overflow-hidden"}`}
              style={{
                transform: `translateX(calc(-50% + ${p.x}%)) rotateY(${p.rotate}deg) scale(${p.scale})`,
                transformOrigin: "50% 50%",
                opacity: p.opacity,
                zIndex: p.z,
                height: inFront || height == null ? undefined : height,
                visibility: far ? "hidden" : undefined,
                transition: motion ?? (jumped.has(s.id) ? "opacity 450ms ease" : undefined),
              }}
              data-offset={offset}
            >
              {/* Only the card in front is in the page's tab order; the others are pictures of where you can turn. */}
              <div inert={!inFront} className={inFront ? "" : "pointer-events-none select-none"}>
                {render(i)}
              </div>
              {!inFront && !far ? (
                <button
                  type="button"
                  className="absolute inset-0 z-10 cursor-pointer rounded-[14px] bg-gradient-to-b from-transparent via-transparent to-black/60"
                  onClick={() => onActive(s.id)}
                  tabIndex={-1}
                  aria-label={`Show ${s.name}`}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
