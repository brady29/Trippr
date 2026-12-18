"use client";

import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { DownIcon } from "./icons";

const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A row of cards that scrolls sideways and snaps to each card's left edge. It scrolls with a trackpad, a swipe, the
 * arrow buttons, or the arrow keys once the row has the focus; Tab through a card's links brings that card into view
 * on its own. A child that renders nothing takes no room (its slot is hidden while empty).
 */
export function Carousel({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  const track = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true, progress: 0 });

  const measure = useCallback(() => {
    const el = track.current;
    if (!el) return;
    const room = el.scrollWidth - el.clientWidth;
    setEdges({ start: el.scrollLeft <= 2, end: el.scrollLeft >= room - 2, progress: room > 0 ? el.scrollLeft / room : 0 });
  }, []);

  useEffect(() => {
    const el = track.current;
    if (!el) return;
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    // Cards appear as their data arrives; the row's width changes without the row itself resizing.
    const mo = typeof MutationObserver === "function" ? new MutationObserver(measure) : null;
    mo?.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [measure]);

  /** About one screenful of cards, less a card's width so the last one seen is still in view. */
  const page = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(el.clientWidth * 0.8, 260), behavior: reduced() ? "auto" : "smooth" });
  };

  const scrollable = !(edges.start && edges.end);
  // Fade the side that has more cards past it, so the row reads as one that goes on.
  const fade = `linear-gradient(to right, ${edges.start ? "#000" : "transparent"} 0, #000 2.5rem, #000 calc(100% - 2.5rem), ${edges.end ? "#000" : "transparent"} 100%)`;
  const arrow =
    "grid h-9 w-9 place-items-center rounded-full border border-line bg-card text-ink shadow-[var(--lift)] transition hover:border-ink-faint disabled:pointer-events-none disabled:opacity-30";

  return (
    <section aria-roledescription="carousel" aria-label={label} className={`relative ${className}`}>
      <ul
        ref={track}
        tabIndex={scrollable ? 0 : -1}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          page(e.key === "ArrowRight" ? 1 : -1);
        }}
        className="home-shelf flex snap-x snap-mandatory scroll-px-1 gap-4 overflow-x-auto px-1 pb-5 pt-1 [scrollbar-width:none] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky [&::-webkit-scrollbar]:hidden"
        style={scrollable ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
        data-testid="home-carousel"
      >
        {Children.map(children, (child) =>
          child == null || child === false ? null : <li className="flex shrink-0 snap-start empty:hidden">{child}</li>,
        )}
      </ul>
      {scrollable ? (
        <div className="mt-1 flex items-center gap-3 px-1">
          <div className="h-0.5 flex-1 overflow-hidden rounded-full bg-line" aria-hidden>
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-150"
              style={{ width: `${Math.max(12, Math.round(edges.progress * 100))}%` }}
            />
          </div>
          <button type="button" className={arrow} onClick={() => page(-1)} disabled={edges.start} aria-label="Previous cards" data-testid="carousel-prev">
            <DownIcon width={16} height={16} className="rotate-90" />
          </button>
          <button type="button" className={arrow} onClick={() => page(1)} disabled={edges.end} aria-label="More cards" data-testid="carousel-next">
            <DownIcon width={16} height={16} className="-rotate-90" />
          </button>
        </div>
      ) : null}
    </section>
  );
}
