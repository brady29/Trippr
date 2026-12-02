"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { arcPath, fitProjection, labelPlan, landDots } from "@/lib/geo/map";

export type MapStop = { code: string; name: string; lat: number; lon: number; mode?: string };

/** Line colours on the night map, which is always dark. */
export const MODE_COLOR: Record<string, string> = {
  flight: "#7aa2f7",
  hsr: "#f2c94c",
  maglev: "#f2c94c",
  train: "#f2c94c",
  road: "#c9ccd2",
  boat: "#56b4e9",
};
const colorOf = (mode?: string) => MODE_COLOR[mode ?? "flight"] ?? MODE_COLOR.flight!;

const PLANE = "M10 0c0-.9-.7-1.4-1.5-1.4H4L-1.4-8h-2.4l2.7 6.6h-4.6l-1.8-2.4h-1.8L-8.4 0l-1.1 3.8h1.8l1.8-2.4h4.6L-3.8 8h2.4L4 1.4h4.5C9.3 1.4 10 .9 10 0z";

/**
 * The route seen from a night flight: the land as a field of dots, each stop
 * a city's lights, and the legs drawing in one after another (flights arc,
 * rail runs yellow) before a plane flies the whole route on a loop. Stops it
 * when it's off screen, and stays still for reduced motion.
 */
export function NightMap({
  stops,
  className = "",
  labels = true,
  legMs: legMsProp,
  flightSeconds,
  label = "Map of the route",
  insetTop = 0,
  insetBottom = 0,
  children,
}: {
  /** Pixels kept clear of the route at the top and bottom, for text laid over the map. */
  insetTop?: number;
  insetBottom?: number;
  stops: MapStop[];
  /** Give it a height (e.g. "h-56"); the width follows the container. */
  className?: string;
  labels?: boolean;
  /** How long each leg takes to draw in; by default the whole route draws in about 3.5 seconds. */
  legMs?: number;
  /** One lap of the plane; by default it scales with the number of legs. */
  flightSeconds?: number;
  label?: string;
  /** Laid over the map, e.g. a headline. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);

  useEffect(() => {
    setStill(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
    const el = box.current;
    if (!el) return;
    const measure = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => setPaused(!entry?.isIntersecting), { rootMargin: "80px" })
        : null;
    io?.observe(el);
    return () => {
      ro?.disconnect();
      io?.disconnect();
    };
  }, []);

  useEffect(() => {
    const s = svg.current;
    if (!s || typeof s.pauseAnimations !== "function") return;
    if (paused) s.pauseAnimations();
    else s.unpauseAnimations();
  }, [paused, size]);

  const geo = useMemo(() => {
    if (!size || size.w < 10 || size.h < 10 || !stops.length) return null;
    const proj = fitProjection(stops, size.w, size.h, { pad: size.w < 420 ? 0.1 : 0.14, insetTop, insetBottom });
    const points = stops.map((s) => proj.project(s));
    const legs = points.slice(1).map((p, i) => ({ d: arcPath(points[i]!, p, stops[i + 1]!.mode ?? "flight"), mode: stops[i + 1]!.mode ?? "flight" }));
    // One continuous path for the plane: every leg's curve, joined end to end.
    const route = legs.length ? `${legs[0]!.d.split("Q")[0]}${legs.map((l) => `Q${l.d.split("Q")[1]}`).join(" ")}` : "";
    return { proj, points, legs, route, plan: labelPlan(points) };
  }, [size, stops, insetTop, insetBottom]);

  // The land: drawn once per size on a canvas (a few thousand dots).
  useEffect(() => {
    const c = canvas.current;
    if (!c || !size || !geo) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const spacing = size.w < 420 ? 5.5 : 6.5;
    for (const d of landDots(geo.proj, size.w, size.h, spacing, geo.points)) {
      const a = 0.13 + d.glow * 0.6;
      ctx.fillStyle = d.glow > 0.05 ? `rgba(255, ${Math.round(205 + 30 * (1 - d.glow))}, ${Math.round(150 + 60 * (1 - d.glow))}, ${a})` : `rgba(201, 204, 210, ${a})`;
      ctx.beginPath();
      ctx.arc(d.x, d.y, spacing * 0.17 + d.glow * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [geo, size]);

  const legMs = legMsProp ?? Math.round(Math.min(650, 3500 / Math.max(1, geo?.legs.length ?? 1)));
  const drawSeconds = ((geo?.legs.length ?? 0) * legMs) / 1000 + 0.3;
  const lap = flightSeconds ?? Math.max(6, (geo?.legs.length ?? 1) * 1.6);

  return (
    <div
      ref={box}
      className={`night-map relative isolate overflow-hidden bg-board ${className}`}
      data-paused={paused ? "" : undefined}
      role="img"
      aria-label={`${label}: ${stops.map((s) => s.name).join(", ")}`}
      data-testid="night-map"
    >
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_115%,rgb(213_43_30/0.22),transparent_60%),radial-gradient(ellipse_at_80%_-20%,rgb(122_162_247/0.18),transparent_55%)]" />
      <canvas ref={canvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />
      {geo && size ? (
        <svg ref={svg} key={stops.map((s) => s.code).join("-")} className="pointer-events-none absolute inset-0" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
          <defs>
            <filter id="nm-glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          {/* Faint guide of the whole route underneath. */}
          {geo.legs.map((l, i) => (
            <path key={`u${i}`} d={l.d} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth={1.25} strokeDasharray={l.mode === "flight" ? "3 4" : undefined} />
          ))}
          <g filter="url(#nm-glow)">
            {geo.legs.map((l, i) => (
              <path
                key={`l${i}`}
                d={l.d}
                fill="none"
                stroke={colorOf(l.mode)}
                strokeWidth={l.mode === "flight" ? 1.75 : 2.5}
                strokeLinecap="round"
                pathLength={1}
                className="nm-draw"
                style={{ animationDelay: `${i * legMs}ms`, animationDuration: `${legMs}ms` }}
              />
            ))}
          </g>
          {geo.points.map((p, i) => (
            <g key={`s${i}`} className="nm-pop" style={{ animationDelay: `${Math.max(0, i * legMs - 120)}ms` }}>
              <circle cx={p.x} cy={p.y} r={9} fill="none" stroke={i === 0 ? "#ff5a4d" : "rgb(255 236 200 / 0.7)"} strokeWidth={1} className="nm-pulse" style={{ animationDelay: `${(i % 5) * 0.45}s` }} />
              <circle cx={p.x} cy={p.y} r={i === 0 ? 4 : 3.2} fill={i === 0 ? "#ff5a4d" : "#fff6e5"} filter="url(#nm-glow)" />
              {labels && geo.plan[i]!.show ? (
                <text
                  x={p.x}
                  y={geo.plan[i]!.above ? p.y - 11 : p.y + 19}
                  textAnchor="middle"
                  className="nm-label"
                >
                  {stops[i]!.code}
                </text>
              ) : null}
            </g>
          ))}
          {!still && geo.route ? (
            <>
              <path d={geo.route} fill="none" stroke="#ffffff" strokeWidth={3} strokeLinecap="round" pathLength={1} strokeDasharray="0.06 2" strokeDashoffset={0.06} opacity={0.85} filter="url(#nm-glow)">
                <animate attributeName="stroke-dashoffset" values="0.06;-0.94" dur={`${lap}s`} begin={`${drawSeconds}s`} repeatCount="indefinite" />
                <animate attributeName="opacity" values="0;0.85;0.85;0" keyTimes="0;0.05;0.92;1" dur={`${lap}s`} begin={`${drawSeconds}s`} repeatCount="indefinite" />
              </path>
              <path d={PLANE} fill="#ffffff" opacity={0} data-testid="night-map-plane">
                <animateMotion path={geo.route} dur={`${lap}s`} begin={`${drawSeconds}s`} repeatCount="indefinite" rotate="auto" calcMode="paced" />
                <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.05;0.92;1" dur={`${lap}s`} begin={`${drawSeconds}s`} repeatCount="indefinite" />
              </path>
            </>
          ) : null}
        </svg>
      ) : null}
      {children}
    </div>
  );
}

/** A small key to the line colours. */
export function NightMapKey({ modes }: { modes: string[] }) {
  const shown = [...new Set(modes.map((m) => (m === "hsr" || m === "maglev" ? "train" : m)))];
  if (shown.length < 2) return null;
  const name: Record<string, string> = { flight: "Flight", train: "Rail", road: "Road", boat: "Boat" };
  return (
    <div className="flex flex-wrap justify-end gap-x-2.5 gap-y-1 font-mono text-[10px] uppercase tracking-[0.12em] text-amber-soft/70">
      {shown.map((m) => (
        <span key={m} className="flex items-center gap-1 whitespace-nowrap">
          <span className="inline-block h-0.5 w-4 rounded-full" style={{ background: colorOf(m) }} />
          {name[m] ?? m}
        </span>
      ))}
    </div>
  );
}
