"use client";

import type { RouteView } from "@gadaboo/contracts";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GlobeIcon } from "./icons";
import { LineMap } from "./line-map";

/** The 3D globe, loaded only when someone opens it. */
const TripGlobe = dynamic(() => import("./trip-globe"), { ssr: false });

/** The box's size in pixels, so the line map is laid out for it rather than squeezed into it. */
function useBoxSize() {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const sync = () => {
      const { width, height } = el.getBoundingClientRect();
      if (width > 0 && height > 0) setSize((was) => (was && was.w === Math.round(width) && was.h === Math.round(height) ? was : { w: Math.round(width), h: Math.round(height) }));
    };
    sync();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { box, size };
}

/**
 * The route as its line view, with the train running along it. The whole picture is one button: it opens the route
 * on the 3D globe. The line map's own stations are left out of the tab order (the button stands for all of it).
 */
export function RouteLineGlobe({
  view,
  className = "",
  onShowStop,
  children,
}: {
  view: RouteView;
  className?: string;
  /** "Show on the route" in the globe's card. */
  onShowStop: (stopId: string) => void;
  /** Laid over the picture, e.g. a caption along the bottom. */
  children?: ReactNode;
}) {
  const { box, size } = useBoxSize();
  const [globe, setGlobe] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const playKey = view.stops.map((s) => s.id).join(",");
  return (
    <div ref={box} className={`group relative overflow-hidden bg-paper-2/60 ${className}`} data-testid="route-line">
      {size ? (
        // inert: the stations can't take the focus or a click; the button over them opens the globe.
        // The layout keeps its own margin round the stations, which leaves room for the badge and caption.
        <div inert className="absolute inset-0">
          <LineMap
            lines={[{ stops: view.stops, color: "var(--color-ink)" }]}
            width={Math.max(200, size.w)}
            height={Math.max(160, size.h)}
            playKey={playKey}
            label={`Line map of ${view.route.name}`}
          />
        </div>
      ) : null}
      <button
        ref={opener}
        type="button"
        onClick={() => setGlobe(true)}
        aria-haspopup="dialog"
        aria-label={`Open ${view.route.name} on the 3D globe`}
        className="absolute inset-0 z-[1] cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky"
        data-testid="open-globe"
      />
      <span className="pointer-events-none absolute right-3 top-3 z-[2] flex items-center gap-1.5 rounded-full border border-line bg-card/85 px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-ink-soft backdrop-blur-sm transition group-hover:border-accent group-hover:text-ink">
        <GlobeIcon width={12} height={12} />
        3D globe
      </span>
      {children ? <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2]">{children}</div> : null}
      {globe ? (
        <TripGlobe
          view={view}
          onClose={() => {
            setGlobe(false);
            opener.current?.focus();
          }}
          onShowStop={(stopId) => {
            setGlobe(false);
            onShowStop(stopId);
          }}
        />
      ) : null}
    </div>
  );
}
