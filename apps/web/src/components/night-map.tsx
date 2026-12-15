"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { arcOver, arcPath, fitProjection, labelPlan, landDots, legCuts, nearLon, vehicleKind, vehicleSteps, type Point, type Projection, type VehicleKind } from "@/lib/geo/map";

export type MapStop = { code: string; name: string; lat: number; lon: number; mode?: string };
/** Where the trip starts from, and how the first stop is reached from there. */
export type MapHome = { code?: string; name: string; lat: number; lon: number; mode?: string };

/** Line colours on the night map, which is always dark. The same as the trip map's at night (map/base.ts): rail green,
 *  flights cyan, roads and boats yellow, so one colour means one way of travelling on every map. */
export const MODE_COLOR: Record<string, string> = {
  flight: "#2ee6ff",
  hsr: "#35f5a1",
  maglev: "#35f5a1",
  train: "#35f5a1",
  road: "#f5ec3a",
  boat: "#f5ec3a",
};
const colorOf = (mode?: string) => MODE_COLOR[mode ?? "flight"] ?? MODE_COLOR.flight!;
/** How thick each kind of leg is drawn: flights thin, everything on the ground or the water heavier. */
const widthOf = (mode?: string) => (mode === "flight" ? 1.75 : 2.5);
/** Boats share the roads' yellow (as on the trip map) and run dotted: dark gaps cut across the drawn line, 3px of
 *  yellow every 7px. The gaps are a separate path, so the leg itself can still draw in. */
const BOAT_GAP = { dash: "4 3", offset: 4, color: "#03040a" } as const;

const PLANE = "M10 0c0-.9-.7-1.4-1.5-1.4H4L-1.4-8h-2.4l2.7 6.6h-4.6l-1.8-2.4h-1.8L-8.4 0l-1.1 3.8h1.8l1.8-2.4h4.6L-3.8 8h2.4L4 1.4h4.5C9.3 1.4 10 .9 10 0z";
const KIND_COLOR: Record<VehicleKind, string> = { plane: MODE_COLOR.flight!, train: MODE_COLOR.train!, bus: MODE_COLOR.road!, ferry: MODE_COLOR.boat! };
const GROUND: VehicleKind[] = ["train", "bus", "ferry"];

/** The opening scene, when the trip's home is known: fade in, fly from home to the first stop, hold, slide to the route. */
const INTRO_IN_MS = 350;
const INTRO_FLY_MS = 1900;
const INTRO_HOLD_MS = 300;
const SLIDE_MS = 900;
/** Laps of the route before the whole story plays again from home. */
const LAPS = 2;

/** A train, bus or ferry on the map: a small dark badge in the line's colour, upright whichever way it travels. */
function Badge({ kind }: { kind: VehicleKind }) {
  return (
    <>
      <circle r={10.5} fill="#03040a" fillOpacity={0.88} stroke={KIND_COLOR[kind]} strokeWidth={1.5} />
      <g transform="translate(-7.2 -7.2) scale(0.6)" fill="none" stroke="#ffffff" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
        {kind === "train" ? (
          <>
            <rect x="4" y="3" width="16" height="13" rx="3" />
            <path d="M4 11h16M8 16l-2 4M16 16l2 4M8.5 13.5h.01M15.5 13.5h.01" />
          </>
        ) : kind === "bus" ? (
          <>
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M3 10h18M7 16v3M17 16v3" />
          </>
        ) : (
          <path d="M2 20c2 1 4 1 6 0s4-1 6 0 4 1 6 0M4 17l-1-5h18l-1 5M12 12V4l6 6" />
        )}
      </g>
    </>
  );
}

/** The land as a field of dots, brighter near the stops: drawn once per size on a canvas (a few thousand dots). */
function Land({ proj, size, lights }: { proj: Projection; size: { w: number; h: number }; lights: Point[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const spacing = size.w < 420 ? 5.5 : 6.5;
    for (const d of landDots(proj, size.w, size.h, spacing, lights)) {
      const a = 0.13 + d.glow * 0.6;
      // Neon city light: rose at the heart of a stop, fading through to cyan; dark land is a cold blue grid of dots.
      ctx.fillStyle = d.glow > 0.05 ? `rgba(${Math.round(46 + 209 * d.glow)}, ${Math.round(230 - 188 * d.glow)}, ${Math.round(255 - 146 * d.glow)}, ${a})` : `rgba(110, 140, 200, ${a})`;
      ctx.beginPath();
      ctx.arc(d.x, d.y, spacing * 0.17 + d.glow * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [proj, size, lights]);
  return <canvas ref={canvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden />;
}

const Glow = ({ id }: { id: string }) => (
  <defs>
    <filter id={id} x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="3" result="b" />
      <feMerge>
        <feMergeNode in="b" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>
);

/**
 * The route seen from a night flight: the land as a field of dots, each stop
 * a city's lights, and the legs drawing in one after another (flights arc,
 * rail runs green). Then the route is travelled on a loop by whatever each
 * leg is travelled by: a plane on flights, a train on rail, a bus on roads, a
 * ferry on boats.
 *
 * With `home`, it opens further out: the flight from home to the first stop
 * on a map wide enough for both, which then slides away in the direction of
 * travel as the route's own map slides in. That story replays after a couple
 * of laps. Stops when it's off screen, and stays still (the route only) for
 * reduced motion.
 */
export function NightMap({
  stops,
  home,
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
  /** Where the trip starts from; when given, the map opens with the journey from there to the first stop. */
  home?: MapHome | null;
  /** Give it a height (e.g. "h-56"); the width follows the container. */
  className?: string;
  labels?: boolean;
  /** How long each leg takes to draw in; by default the whole route draws in about 3.5 seconds. */
  legMs?: number;
  /** One lap of the route; by default it scales with the number of legs. */
  flightSeconds?: number;
  label?: string;
  /** Laid over the map, e.g. a headline. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [paused, setPaused] = useState(false);
  const [still, setStill] = useState(false);
  /** Counts replays of the story; changing it starts every animation again. */
  const [cycle, setCycle] = useState(0);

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

  const geo = useMemo(() => {
    if (!size || size.w < 10 || size.h < 10 || !stops.length) return null;
    const proj = fitProjection(stops, size.w, size.h, { pad: size.w < 420 ? 0.1 : 0.14, insetTop, insetBottom });
    const points = stops.map((s) => proj.project(s));
    const legs = points.slice(1).map((p, i) => ({ d: arcPath(points[i]!, p, stops[i + 1]!.mode ?? "flight"), mode: stops[i + 1]!.mode ?? "flight" }));
    // One continuous path for the lap: every leg's curve, joined end to end.
    const route = legs.length ? `${legs[0]!.d.split("Q")[0]}${legs.map((l) => `Q${l.d.split("Q")[1]}`).join(" ")}` : "";
    // Which vehicle is on which leg, and where along the lap each leg starts.
    const kinds = legs.map((l) => vehicleKind(l.mode));
    const cuts = legCuts(legs.map((l) => l.d));
    return { proj, points, legs, route, kinds, cuts, plan: labelPlan(points) };
  }, [size, stops, insetTop, insetBottom]);

  const homeLat = home?.lat;
  const homeLon = home?.lon;
  const homeMode = home?.mode ?? "flight";
  const intro = useMemo(() => {
    const first = stops[0];
    if (still || !size || size.w < 10 || size.h < 10 || !first || homeLat == null || homeLon == null) return null;
    if (!Number.isFinite(homeLat) || !Number.isFinite(homeLon)) return null;
    // Across the Pacific the short way round, not back across the whole map.
    const from = { lon: nearLon(homeLon, first.lon), lat: homeLat };
    if (Math.hypot(from.lon - first.lon, from.lat - first.lat) < 0.5) return null;
    const proj = fitProjection([from, first], size.w, size.h, { pad: size.w < 420 ? 0.14 : 0.18, insetTop, insetBottom });
    const a = proj.project(from);
    const b = proj.project(first);
    // The view follows the traveller: the opening map leaves the way they came from.
    return { proj, a, b, lights: [a, b], d: arcOver(a, b, homeMode), shift: a.x >= b.x ? "100%" : "-100%" };
  }, [still, size, stops, homeLat, homeLon, homeMode, insetTop, insetBottom]);

  const legCount = geo?.legs.length ?? 0;
  const legMs = legMsProp ?? Math.round(Math.min(650, 3500 / Math.max(1, legCount)));
  const lap = flightSeconds ?? Math.max(6, Math.max(1, legCount) * 1.6);
  /** When the route's own map starts drawing: straight away, or as the opening scene slides off. */
  const offsetMs = intro ? INTRO_IN_MS + INTRO_FLY_MS + INTRO_HOLD_MS + SLIDE_MS - 150 : 0;
  const drawSeconds = (offsetMs + legCount * legMs) / 1000 + 0.3;
  const storyMs = intro && legCount ? Math.round(drawSeconds * 1000 + LAPS * lap * 1000 + 250) : 0;
  const stopsKey = stops.map((s) => s.code).join("-");

  // Off screen everything is paused where it is, so the story starts over when the map comes back.
  useEffect(() => {
    if (!storyMs || paused) return;
    const t = setTimeout(() => setCycle((c) => c + 1), storyMs);
    return () => clearTimeout(t);
  }, [storyMs, paused, cycle]);
  const wasPaused = useRef(false);
  useEffect(() => {
    if (wasPaused.current && !paused && storyMs) setCycle((c) => c + 1);
    wasPaused.current = paused;
  }, [paused, storyMs]);

  useEffect(() => {
    for (const s of box.current?.querySelectorAll("svg") ?? []) {
      if (typeof s.pauseAnimations !== "function") continue;
      if (paused) s.pauseAnimations();
      else s.unpauseAnimations();
    }
  }, [paused, size, cycle, intro]);

  const repeat = storyMs ? String(LAPS) : "indefinite";
  const begin = `${drawSeconds}s`;
  const homeKind = vehicleKind(homeMode);
  const homeLabel = home ? (home.name.length <= 12 ? home.name : (home.code ?? home.name.slice(0, 12))).toUpperCase() : "";
  const slide = intro ? ({ "--nm-shift": intro.shift, "--nm-slide-ms": `${SLIDE_MS}ms`, "--nm-slide-delay": `${INTRO_IN_MS + INTRO_FLY_MS + INTRO_HOLD_MS}ms` } as CSSProperties) : undefined;

  return (
    <div
      ref={box}
      className={`night-map relative isolate overflow-hidden bg-board ${className}`}
      data-paused={paused ? "" : undefined}
      role="img"
      aria-label={`${label}: ${home && intro ? `from ${home.name}, ` : ""}${stops.map((s) => s.name).join(", ")}`}
      data-testid="night-map"
    >
      <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_50%_115%,rgb(255_42_109/0.24),transparent_60%),radial-gradient(ellipse_at_80%_-20%,rgb(46_230_255/0.18),transparent_55%)]" />
      {intro && size && home ? (
        <div key={`home-${stopsKey}-${cycle}`} className="nm-intro pointer-events-none absolute inset-0" style={slide} data-testid="night-map-intro" data-from={home.name}>
          <Land proj={intro.proj} size={size} lights={intro.lights} />
          <svg className="absolute inset-0" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
            <Glow id="nm-glow-home" />
            <path d={intro.d} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth={1.25} strokeDasharray={homeKind === "plane" ? "3 4" : undefined} />
            <path
              d={intro.d}
              fill="none"
              stroke={colorOf(homeMode)}
              strokeWidth={homeKind === "plane" ? 1.75 : 2.5}
              strokeLinecap="round"
              pathLength={1}
              className="nm-draw"
              filter="url(#nm-glow-home)"
              style={{ animationDelay: `${INTRO_IN_MS}ms`, animationDuration: `${INTRO_FLY_MS}ms` }}
            />
            <g className="nm-pop">
              <circle cx={intro.a.x} cy={intro.a.y} r={9} fill="none" stroke="#ff2a6d" strokeWidth={1} className="nm-pulse" />
              <circle cx={intro.a.x} cy={intro.a.y} r={4} fill="#ff2a6d" filter="url(#nm-glow-home)" />
              <text x={intro.a.x} y={intro.a.y > 34 ? intro.a.y - 11 : intro.a.y + 19} textAnchor="middle" className="nm-label">
                {homeLabel}
              </text>
            </g>
            <g className="nm-pop" style={{ animationDelay: `${INTRO_IN_MS + INTRO_FLY_MS - 250}ms` }}>
              <circle cx={intro.b.x} cy={intro.b.y} r={9} fill="none" stroke="rgb(122 247 255 / 0.7)" strokeWidth={1} className="nm-pulse" />
              <circle cx={intro.b.x} cy={intro.b.y} r={3.2} fill="#d8fdff" filter="url(#nm-glow-home)" />
              <text x={intro.b.x} y={intro.b.y > 34 ? intro.b.y - 11 : intro.b.y + 19} textAnchor="middle" className="nm-label">
                {stops[0]!.code}
              </text>
            </g>
            {/* The traveller leaves home as the line starts drawing and stays at its head (same easing as nm-draw). */}
            <g opacity={0} data-testid="night-map-home-vehicle" data-kind={homeKind}>
              <set attributeName="opacity" to="1" begin={`${INTRO_IN_MS / 1000}s`} fill="freeze" />
              <animateMotion
                path={intro.d}
                dur={`${INTRO_FLY_MS / 1000}s`}
                begin={`${INTRO_IN_MS / 1000}s`}
                fill="freeze"
                rotate={homeKind === "plane" ? "auto" : undefined}
                calcMode="spline"
                keyPoints="0;1"
                keyTimes="0;1"
                keySplines="0.55 0.1 0.35 1"
              />
              {homeKind === "plane" ? <path d={PLANE} fill="#ffffff" /> : <Badge kind={homeKind} />}
            </g>
          </svg>
        </div>
      ) : null}
      {geo && size ? (
        <div key={`route-${stopsKey}-${cycle}`} className={`pointer-events-none absolute inset-0 ${intro ? "nm-slide-in" : ""}`} style={slide}>
          <Land proj={geo.proj} size={size} lights={geo.points} />
          <svg className="absolute inset-0" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
            <Glow id="nm-glow" />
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
                  strokeWidth={widthOf(l.mode)}
                  strokeLinecap="round"
                  pathLength={1}
                  className="nm-draw"
                  style={{ animationDelay: `${offsetMs + i * legMs}ms`, animationDuration: `${legMs}ms` }}
                />
              ))}
            </g>
            {geo.legs.map((l, i) =>
              l.mode === "boat" ? (
                <path key={`b${i}`} d={l.d} fill="none" stroke={BOAT_GAP.color} strokeWidth={4} strokeDasharray={BOAT_GAP.dash} strokeDashoffset={BOAT_GAP.offset} />
              ) : null,
            )}
            {geo.points.map((p, i) => (
              <g key={`s${i}`} className="nm-pop" style={{ animationDelay: `${offsetMs + Math.max(0, i * legMs - 120)}ms` }}>
                <circle cx={p.x} cy={p.y} r={9} fill="none" stroke={i === 0 ? "#ff2a6d" : "rgb(122 247 255 / 0.7)"} strokeWidth={1} className="nm-pulse" style={{ animationDelay: `${(i % 5) * 0.45}s` }} />
                <circle cx={p.x} cy={p.y} r={i === 0 ? 4 : 3.2} fill={i === 0 ? "#ff2a6d" : "#d8fdff"} filter="url(#nm-glow)" />
                {labels && geo.plan[i]!.show ? (
                  <text x={p.x} y={geo.plan[i]!.above ? p.y - 11 : p.y + 19} textAnchor="middle" className="nm-label">
                    {stops[i]!.code}
                  </text>
                ) : null}
              </g>
            ))}
            {!still && geo.route ? (
              <>
                <path d={geo.route} fill="none" stroke="#ffffff" strokeWidth={3} strokeLinecap="round" pathLength={1} strokeDasharray="0.06 2" strokeDashoffset={0.06} opacity={0} filter="url(#nm-glow)">
                  <animate attributeName="stroke-dashoffset" values="0.06;-0.94" dur={`${lap}s`} begin={begin} repeatCount={repeat} />
                  <animate attributeName="opacity" values="0;0.85;0.85;0" keyTimes="0;0.05;0.92;1" dur={`${lap}s`} begin={begin} repeatCount={repeat} />
                </path>
                {/* Whatever travels each leg: all of them ride the lap together, and each shows only on its own legs. */}
                <g opacity={0} data-testid="night-map-vehicles" data-kinds={geo.kinds.join(" ")}>
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.05;0.92;1" dur={`${lap}s`} begin={begin} repeatCount={repeat} />
                  {geo.kinds.includes("plane") ? (
                    <g>
                      <animateMotion path={geo.route} dur={`${lap}s`} begin={begin} repeatCount={repeat} rotate="auto" calcMode="paced" />
                      <path d={PLANE} fill="#ffffff" opacity={0} data-testid="night-map-plane">
                        <animate attributeName="opacity" calcMode="discrete" {...vehicleSteps(geo.kinds, geo.cuts, "plane")} dur={`${lap}s`} begin={begin} repeatCount={repeat} />
                      </path>
                    </g>
                  ) : null}
                  <g>
                    <animateMotion path={geo.route} dur={`${lap}s`} begin={begin} repeatCount={repeat} calcMode="paced" />
                    {GROUND.filter((k) => geo.kinds.includes(k)).map((k) => (
                      <g key={k} opacity={0} data-testid="night-map-vehicle" data-kind={k}>
                        <animate attributeName="opacity" calcMode="discrete" {...vehicleSteps(geo.kinds, geo.cuts, k)} dur={`${lap}s`} begin={begin} repeatCount={repeat} />
                        <Badge kind={k} />
                      </g>
                    ))}
                  </g>
                </g>
              </>
            ) : null}
          </svg>
        </div>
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
          {/* The key draws each line as the map does: its colour, its thickness, and the boats' dots. */}
          <svg width="16" height="4" viewBox="0 0 16 4" aria-hidden className="shrink-0">
            <line x1="0" y1="2" x2="16" y2="2" stroke={colorOf(m)} strokeWidth={widthOf(m)} strokeDasharray={m === "boat" ? "3 4" : undefined} />
          </svg>
          {name[m] ?? m}
        </span>
      ))}
    </div>
  );
}
