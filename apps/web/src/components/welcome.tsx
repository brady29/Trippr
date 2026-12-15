"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePageTitle } from "@/lib/title";
import {
  clamp,
  distanceKm,
  easeInOutCubic,
  lerp,
  lonDelta,
  range,
  slerp,
  smoothstep,
  toLonLat,
  toVec,
  angleBetween,
  type Vec3,
} from "@/lib/geo/globe";
import { STAMPS } from "./passport-stamps";
import { RouteGlobe, type GlobeStop } from "./route-globe";
import { Flaps } from "./shell";

/** A sample trip for the welcome scene: westward round the world, from Tokyo to Mexico City. */
export const SAMPLE: GlobeStop[] = [
  { code: "TYO", name: "Tokyo", lat: 35.68, lon: 139.69 },
  { code: "BJS", name: "Beijing", lat: 39.9, lon: 116.4, mode: "flight" },
  { code: "SIN", name: "Singapore", lat: 1.35, lon: 103.82, mode: "flight" },
  { code: "DXB", name: "Dubai", lat: 25.2, lon: 55.27, mode: "flight" },
  { code: "ROM", name: "Rome", lat: 41.9, lon: 12.5, mode: "flight" },
  { code: "LON", name: "London", lat: 51.51, lon: -0.13, mode: "flight" },
  { code: "NYC", name: "New York", lat: 40.71, lon: -74.01, mode: "flight" },
  { code: "MEX", name: "Mexico City", lat: 19.43, lon: -99.13, mode: "flight" },
];
const LEGS = SAMPLE.length - 1;
const VECS = SAMPLE.map((s) => toVec(s.lon, s.lat));
const LEG_KM = VECS.slice(1).map((v, i) => distanceKm(VECS[i]!, v));
const TOTAL_KM = LEG_KM.reduce((a, b) => a + b, 0);
const MODE_NAME: Record<string, string> = { flight: "Flight", hsr: "High-speed rail", train: "Sleeper train", road: "Road", boat: "Ferry" };

/** The departures board's rows: one per leg of the sample trip. */
const DEPARTURES = SAMPLE.slice(1).map((s, i) => ({
  time: ["08:40", "10:15", "02:30", "09:05", "13:50", "11:20", "17:45"][i] ?? "--:--",
  dest: s.name,
  via: `${MODE_NAME[s.mode ?? "flight"] ?? "Flight"} TR ${String(102 + i * 17).padStart(3, "0")}`,
}));

/*
 * The scroll. The globe stays pinned while the page scrolls over it, and every beat is a window of the stage's
 * progress (0 at its top, 1 when its last screen is reached). The blocks of copy are sized in svh to match.
 */
const SVH = { hero: 100, dive: 50, chapter: 120, final: 150 };
const CHAPTERS = 4;
const TOTAL_SVH = SVH.hero + SVH.dive + CHAPTERS * SVH.chapter + SVH.final;
/** Progress at the moment the page has scrolled `svh` down. */
const at = (svh: number) => svh / (TOTAL_SVH - 100);
// 0–30svh      the hero: the globe turns on its own behind the pitch
// 30–140svh    the camera turns to Asia and dives onto Tokyo
// 120–600svh   the route draws itself, two legs per chapter, the camera riding the traveller
// 600–680svh   the camera pulls back, and the globe turns slowly so the whole loop round the world comes past
const BEATS = { dive: [at(30), at(140)], light: [at(100), at(135)], route: [at(120), at(600)], pull: [at(600), 1] } as const;

type Cam = { lon: number; lat: number; roll: number; cx: number; cy: number; radius: number };
const SHOTS = {
  hero: { wide: { cx: 0.71, cy: 0.53, radius: 0.4, roll: -16 }, narrow: { cx: 0.62, cy: 0.12, radius: 0.5, roll: -12 } },
  route: { wide: { cx: 0.62, cy: 0.5, radius: 1.15, roll: -6 }, narrow: { cx: 0.5, cy: 0.36, radius: 1.2, roll: -6 } },
  final: { wide: { cx: 0.68, cy: 0.47, radius: 0.5, roll: -12 }, narrow: { cx: 0.5, cy: 0.3, radius: 0.5, roll: -12 } },
};
/** Where the pulled-back camera looks before the globe starts turning: over the Atlantic, the route's last legs. */
const FINAL_LOOK = { lon: -45, lat: 40 };

const mixCam = (a: Cam, b: Cam, t: number): Cam => ({
  lon: a.lon + lonDelta(a.lon, b.lon) * t,
  lat: lerp(a.lat, b.lat, t),
  roll: lerp(a.roll, b.roll, t),
  cx: lerp(a.cx, b.cx, t),
  cy: lerp(a.cy, b.cy, t),
  radius: lerp(a.radius, b.radius, t),
});

type Scene = Cam & { drawn: number; lit: number[]; dim: number; hud: number };

/**
 * Where everything should be at progress p (before smoothing). `spin` is how far, in degrees, the finished globe has
 * turned by itself since the camera pulled back.
 */
function scene(p: number, time: number, wide: boolean, spin = 0): Scene {
  const shot = (k: keyof typeof SHOTS) => SHOTS[k][wide ? "wide" : "narrow"];
  const route = range(p, ...BEATS.route) * LEGS;
  const leg = Math.min(LEGS - 1, Math.floor(route));
  const t = easeInOutCubic(clamp(route - leg));
  const drawn = route >= LEGS ? LEGS : leg + t;
  // The camera rides the traveller, a little south of it so the arc above has room.
  const rider = toLonLat(slerp(VECS[leg]!, VECS[leg + 1]!, t));
  const look = { lon: rider.lon, lat: rider.lat - 6 };
  // Long hauls pull the camera back mid-air, so both ends of an ocean crossing come into view.
  const span = Math.min(1, angleBetween(VECS[leg]!, VECS[leg + 1]!) / 0.9);
  const routeCam: Cam = { ...shot("route"), ...look, radius: shot("route").radius * (1 - 0.5 * Math.sin(Math.PI * t) * span) };
  const heroCam: Cam = { ...shot("hero"), lon: 112 + time * 6, lat: 14 };
  const finalCam: Cam = { ...shot("final"), lon: FINAL_LOOK.lon + spin, lat: FINAL_LOOK.lat };
  const dive = easeInOutCubic(range(p, ...BEATS.dive));
  const pull = easeInOutCubic(range(p, ...BEATS.pull));
  const cam = mixCam(mixCam(heroCam, routeCam, dive), finalCam, pull);
  const lit = SAMPLE.map((_, i) => (i === 0 ? smoothstep(range(p, ...BEATS.light)) : clamp((drawn - i + 0.25) * 4)));
  return {
    ...cam,
    drawn,
    lit,
    // On a phone the globe rises over the top of the pitch, a little dimmed until the page moves on.
    dim: wide ? 1 : lerp(0.8, 1, dive),
    hud: range(p, at(70), at(130)),
  };
}

/** A departures board whose rows turn like split flaps: it follows the route's leg, or ticks along by itself. */
function DeparturesBoard({ leg }: { leg: number }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (leg >= 0 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => setTick((s) => (s + 1) % DEPARTURES.length), 3600);
    return () => window.clearInterval(t);
  }, [leg]);
  const start = leg >= 0 ? leg : tick;
  // Following the route, the board runs out at the last stop; ticking by itself, it goes round.
  const rows = leg >= 0 ? DEPARTURES.slice(leg, leg + 3) : [0, 1, 2].map((i) => DEPARTURES[(start + i) % DEPARTURES.length]!);
  return (
    <div className="flaps-pass rounded-2xl bg-[#27355c]/95 p-4 text-[#b4bdd4] shadow-[0_1px_2px_rgb(0_0_0/0.25),0_18px_40px_-22px_rgb(0_0_0/0.7)]" data-testid="departures-board">
      <div className="mb-2.5 grid grid-cols-[4.6rem_minmax(0,1fr)_auto] gap-2 border-b border-[#34446f] pb-2 font-mono text-[10px] uppercase tracking-[0.18em]">
        <span>Time</span>
        <span>Destination</span>
        <span>Status</span>
      </div>
      <ul className="space-y-1.5">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[4.6rem_minmax(0,1fr)_auto] items-center gap-2">
            <span className="whitespace-nowrap text-[13px]">
              <Flaps text={r.time} size="sm" className="flex-nowrap" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[13px]">
                <Flaps text={r.dest.padEnd(9, " ")} size="sm" />
              </span>
              <span className="block truncate font-mono text-[10px] uppercase tracking-[0.14em]">{r.via}</span>
            </span>
            <span className={`flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] ${i === 0 ? "text-[#f7941d]" : "text-[#5cc28e]"}`}>
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${i === 0 ? "blink bg-[#f7941d]" : "bg-[#5cc28e]"}`} />
              {i === 0 ? (leg >= 0 ? "Departed" : "Boarding") : "On time"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Where each card's stamps sit on its strip of passport page, by how many it has: left and top in percent of the
 * strip, width in percent of the strip, and a tilt in degrees. They overlap a little, as stamps on a full page do.
 */
type Spot = { x: number; y: number; w: number; tilt: number };
const STAMP_LAYOUT: Record<number, Spot[]> = {
  1: [{ x: 36, y: 0, w: 26, tilt: -8 }],
  2: [
    { x: 6, y: 2, w: 37, tilt: -5 },
    { x: 52, y: 6, w: 37, tilt: 4 },
  ],
  3: [
    { x: 0, y: 4, w: 34, tilt: -6 },
    { x: 32, y: 14, w: 34, tilt: 4 },
    { x: 65, y: 0, w: 34, tilt: -3 },
  ],
};
/** The spots for n stamps: the drawn layouts up to three, then an even, overlapping row of smaller stamps. */
export function stampSpots(n: number): Spot[] {
  const drawn = STAMP_LAYOUT[n];
  if (drawn) return drawn;
  const w = Math.max(18, Math.min(34, 130 / n));
  return Array.from({ length: n }, (_, k) => ({ x: n > 1 ? (k * (100 - w)) / (n - 1) : 0, y: k % 2 ? 14 : 2, w, tilt: k % 2 ? 4 : -5 }));
}

/** What Gadaboo does, told two legs at a time while the route draws behind it. */
const FEATURES = [
  {
    title: "Vote on ideas",
    body: "Gadaboo gathers photos and clips of every place. Everyone votes them up or down, and Gadaboo takes your taste into account, so the places the whole group loves rise to the top.",
  },
  {
    title: "Every route on one map",
    body: "Draft a few routes and compare them side by side. Gadaboo checks each one for visa days and fixed dates before anyone books.",
  },
  {
    title: "Split the costs",
    body: "Bookings, the budget and who owes whom, in any currency, kept in one place for the whole group.",
  },
  {
    title: "Works with no signal",
    body: "Today's plan, your tickets and your hotels stay on your phone for when the train loses signal.",
  },
] as const;

const km = (n: number) => Math.round(n).toLocaleString("en-US");
const coord = (v: Vec3) => {
  const { lon, lat } = toLonLat(v);
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
};

/**
 * The pinned globe and the loop that drives it. One animation frame per screen refresh reads how far the stage has
 * scrolled, eases the camera towards where the scroll says it should be, draws the globe and writes the readouts
 * straight onto their elements; React only hears about it when the leg changes, for the departures board.
 */
function useGlobeStage() {
  const stage = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const land = useRef<HTMLCanvasElement>(null);
  const front = useRef<HTMLCanvasElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const legText = useRef<HTMLSpanElement>(null);
  const coordText = useRef<HTMLSpanElement>(null);
  const kmText = useRef<HTMLSpanElement>(null);
  const stopsText = useRef<HTMLSpanElement>(null);
  const bars = useRef<HTMLSpanElement>(null);
  const [leg, setLeg] = useState(-1);

  useEffect(() => {
    const section = stage.current;
    const box = pin.current;
    if (!section || !box || !back.current || !land.current || !front.current) return;
    const cards = [...section.querySelectorAll<HTMLElement>("[data-stamp-card]")];
    let globe: RouteGlobe;
    try {
      globe = new RouteGlobe(back.current, land.current, front.current, SAMPLE);
    } catch {
      // No globe and no loop to press the stamps: show them where they lie.
      cards.forEach((el) => el.setAttribute("data-stamped", ""));
      return;
    }
    globe.loadLand();
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    // The same test as the stylesheet's lg breakpoint, so the camera and the layout always agree.
    const wideQuery = window.matchMedia?.("(min-width: 1024px)");
    let wide = wideQuery?.matches ?? true;
    const onWide = (e: MediaQueryListEvent) => (wide = e.matches);
    wideQuery?.addEventListener("change", onWide);
    // One svh in pixels (the pinned box is 100svh tall), and the opening block's real height, which grows past
    // 100svh when the pitch and the sign-in card don't fit on a short screen.
    let svh = 1;
    let heroH = 1;
    const fit = () => {
      const r = box.getBoundingClientRect();
      globe.resize(r.width, r.height);
      svh = Math.max(1, r.height / 100);
      heroH = Math.max(1, hero.current?.offsetHeight ?? r.height);
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(box);
    if (hero.current) sizes.observe(hero.current);
    let onScreen = true;
    const seen = new IntersectionObserver(([e]) => (onScreen = e?.isIntersecting ?? true));
    seen.observe(section);

    let cam: Scene | null = null;
    let last = performance.now();
    // Degrees the finished globe has turned by itself; it turns only once the camera has pulled back.
    let spin = 0;
    let shownLeg = -2;
    // What the last drawn frame was drawn from, to skip frames that would come out the same.
    let drawnFrom = { p: Number.NaN, revision: -1, wide };
    let tick = 0;
    const written = { leg: "", coord: "", km: "", stops: "", bars: -1, hud: -1, dim: -1, stamped: -1 };
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!onScreen || document.hidden) return;
      // Every measurement first, before anything is written, so the browser lays the page out once a frame.
      const scrolled = -section.getBoundingClientRect().top;
      const line = window.innerHeight * 0.66;
      const cardTops = cards.map((el) => el.getBoundingClientRect().top);

      // Progress in the beats' own unit: the opening block counts as 100svh however tall it really is.
      const inSvh = scrolled < heroH ? (Math.max(0, scrolled) / heroH) * SVH.hero : SVH.hero + (scrolled - heroH) / svh;
      const p = clamp(inSvh / (TOTAL_SVH - 100));
      const time = reduced ? 0 : now / 1000;
      if (!reduced) spin = (spin + dt * 7 * easeInOutCubic(range(p, ...BEATS.pull))) % 360;
      const target = scene(p, time, wide, spin);
      if (!cam || reduced) cam = target;
      else {
        // Ease towards the target, so a flick of the wheel glides instead of jumping.
        const k = 1 - Math.exp(-dt * 5.5);
        const prev: Scene = cam;
        cam = {
          ...mixCam(prev, target, k),
          drawn: lerp(prev.drawn, target.drawn, k),
          lit: target.lit.map((v, i) => lerp(prev.lit[i] ?? 0, v, k)),
          dim: lerp(prev.dim, target.dim, k),
          hud: lerp(prev.hud, target.hud, k),
        };
      }
      // Nothing moved: with reduced motion the frame would be the same as the last, so skip it; otherwise only the
      // slow ambient motion is left, which needs half the frames.
      const same = p === drawnFrom.p && globe.revision === drawnFrom.revision && wide === drawnFrom.wide;
      const settled =
        Math.abs(lonDelta(cam.lon, target.lon)) < 0.05 && Math.abs(cam.lat - target.lat) < 0.05 && Math.abs(cam.radius - target.radius) < 0.001 && Math.abs(cam.drawn - target.drawn) < 0.001;
      if (same && (reduced || (settled && tick++ % 2))) return;
      drawnFrom = { p, revision: globe.revision, wide };
      globe.draw({ ...cam, ghost: 1, time });

      // The readouts, written only when they change.
      const drawn = cam.drawn;
      const i = Math.min(LEGS - 1, Math.floor(drawn));
      const frac = clamp(drawn - i);
      const from = SAMPLE[i]!;
      const to = SAMPLE[i + 1]!;
      const legLine = `Leg ${String(i + 1).padStart(2, "0")}/${String(LEGS).padStart(2, "0")} · ${from.code} → ${to.code} · ${MODE_NAME[to.mode ?? "flight"] ?? "Flight"}`;
      const flown = LEG_KM.slice(0, i).reduce((a, b) => a + b, 0) + (LEG_KM[i] ?? 0) * frac;
      const where = coord(slerp(VECS[i]!, VECS[i + 1]!, frac));
      const lit = cam.lit.filter((v) => v > 0.5).length;
      if (legText.current && written.leg !== legLine) legText.current.textContent = written.leg = legLine;
      if (coordText.current && written.coord !== where) coordText.current.textContent = written.coord = where;
      const kmLine = km(flown);
      if (kmText.current && written.km !== kmLine) kmText.current.textContent = written.km = kmLine;
      const stopsLine = `${lit}/${SAMPLE.length}`;
      if (stopsText.current && written.stops !== stopsLine) stopsText.current.textContent = written.stops = stopsLine;
      const done = drawn >= LEGS - 0.001 ? LEGS : i;
      if (bars.current && written.bars !== done) {
        written.bars = done;
        [...bars.current.children].forEach((b, j) => b.toggleAttribute("data-on", j < done || (j === i && drawn > 0.02)));
      }
      const hudA = Math.round(cam.hud * 100) / 100;
      if (hud.current && written.hud !== hudA) hud.current.style.opacity = String((written.hud = hudA));
      const dimA = Math.round(cam.dim * 100) / 100;
      if (written.dim !== dimA) box.style.setProperty("--globe-dim", String((written.dim = dimA)));
      // A card's stamps land, one after another, once its top is two thirds of the way up the screen, and lift
      // again when it goes back down.
      const stamped = cardTops.filter((top) => top < line).length;
      if (written.stamped !== stamped) {
        written.stamped = stamped;
        cards.forEach((el, k) => el.toggleAttribute("data-stamped", k < stamped));
      }
      const nextLeg = p > BEATS.route[0] - 0.01 ? i : -1;
      if (nextLeg !== shownLeg) {
        shownLeg = nextLeg;
        setLeg(nextLeg);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      wideQuery?.removeEventListener("change", onWide);
      sizes.disconnect();
      seen.disconnect();
      globe.dispose();
    };
  }, []);

  return { stage, pin, hero, back, land, front, hud, legText, coordText, kmText, stopsText, bars, leg };
}

/** The pass's tab: a short orange bar before a label. */
function Tab() {
  return <span className="mr-2.5 inline-block h-[2px] w-[0.9em] rounded-full bg-[#f7941d] align-[0.32em]" aria-hidden />;
}

/**
 * The welcome page for someone signed out, set like a passport opened on a seat-back map: a navy globe pinned behind
 * the page. It turns by itself behind the pitch and the sign-in pass; scrolling dives onto Tokyo and flies a sample
 * trip west round the world to Mexico City, the camera riding the plane, while four cards say what Gadaboo does and
 * each card is stamped with the passport stamps of the countries its flights land in. At the end the camera pulls back
 * and the globe turns to show the whole loop.
 */
export function Welcome({ children }: { children: ReactNode }) {
  usePageTitle("Plan the big trip together");
  const g = useGlobeStage();
  const left = "mx-auto w-full max-w-6xl px-4 sm:px-6";
  return (
    <main className="pb-16">
      {/* The stamps wait above the page from the first paint (see the stylesheet); without a script they are simply
          there. */}
      <section ref={g.stage} className="relative bg-[#18223f] text-[#b4bdd4]" aria-label="Gadaboo" data-armed="">
        <noscript>
          <style>{"[data-armed] [data-stamp-card] .stamp-ink { opacity: 0.92 !important; transform: none !important; }"}</style>
        </noscript>
        <p className="sr-only">A globe turns as you scroll and draws a sample trip round the world from Tokyo to Mexico City, one flight at a time.</p>
        {/* The pinned stage: everything the scroll moves. Decorative; what it says is in the copy that scrolls over it. */}
        <div
          ref={g.pin}
          className="sticky top-0 h-svh overflow-hidden bg-[radial-gradient(ellipse_at_68%_45%,#26365f_0%,#1c2747_45%,#151d36_100%)]"
          aria-hidden
        >
          <div className="globe-in absolute inset-0 opacity-[var(--globe-dim,1)]">
            <canvas ref={g.back} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.land} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.front} className="absolute inset-0 h-full w-full" />
          </div>
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_60%,rgb(17_24_46/0.7)_100%)]" />

          <div ref={g.hud} className="absolute inset-0 opacity-0">
            <div className="absolute right-4 top-4 w-[min(22rem,calc(100%-2rem))] text-right sm:right-6 sm:top-6">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#b4bdd4]">
                <Tab />
                Sample trip · round the world
              </div>
              <div className="mt-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-white">
                <span ref={g.legText} />
              </div>
              <div className="mt-0.5 font-mono text-[10px] tracking-[0.12em] text-[#b4bdd4] tabular-nums">
                <span ref={g.coordText} />
              </div>
              <span ref={g.bars} className="ml-auto mt-2.5 flex w-40 gap-1">
                {Array.from({ length: LEGS }, (_, i) => (
                  <span key={i} className="h-1 flex-1 rounded-full bg-white/15 transition-colors data-[on]:bg-[#f7941d]" />
                ))}
              </span>
            </div>
            <div className="absolute bottom-5 right-4 hidden w-[22rem] lg:right-6 lg:block">
              <DeparturesBoard leg={g.leg} />
            </div>
            <div className="absolute bottom-5 right-[25rem] hidden lg:block">
              <div className="font-mono text-[10px] uppercase tracking-[0.18em]">Distance travelled</div>
              <div className="mt-0.5 text-3xl font-bold leading-none tracking-tight text-white tabular-nums">
                <span ref={g.kmText}>0</span>
                <span className="ml-1.5 font-mono text-[11px] font-normal tracking-[0.14em] text-[#b4bdd4]">/ {km(TOTAL_KM)} km</span>
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em]">
                Stops reached <span ref={g.stopsText} className="font-semibold text-[#f7941d] tabular-nums" />
              </div>
            </div>
          </div>
        </div>

        {/* The copy, scrolling over the pinned globe. */}
        <div className="relative" style={{ marginTop: "-100svh" }}>
          <div ref={g.hero} className={`${left} flex flex-col justify-center pb-10 pt-8 lg:pt-4`} style={{ minHeight: `${SVH.hero}svh` }}>
            <div className="rise max-w-xl space-y-5">
              <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#b4bdd4]">
                <Tab />
                Group trip planner
              </div>
              <h1 className="font-sans text-4xl font-bold leading-[1.04] tracking-tight text-white sm:text-5xl lg:text-[3.5rem]">
                Plan the big trip with your{" "}
                <span className="relative whitespace-nowrap">
                  whole group
                  <svg viewBox="0 0 200 12" preserveAspectRatio="none" className="absolute -bottom-1.5 left-0 h-2.5 w-full text-[#f7941d]" aria-hidden>
                    <path d="M2 9C50 3 140 2 198 7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                  </svg>
                </span>
                .
              </h1>
              <p className="max-w-md text-[15px] leading-relaxed text-[#d3d8e6] [text-shadow:0_1px_12px_rgb(21_29_54)]">
                Tell Gadaboo where the group wants to go and when, and it drafts a route for everyone. Gadaboo takes your taste into account: everyone votes on ideas, and it keeps an eye on visa days, fixed-date events, bookings and the budget.
              </p>
              {/* The sign-in card straight after the pitch, at every width, so signing in is on the first screen. */}
              <div id="sign-in" className="max-w-md scroll-mt-6" data-testid="welcome-sign-in">
                {children}
              </div>
              <p className="hidden items-center gap-2.5 pt-2 font-mono text-[10px] uppercase tracking-[0.2em] text-[#b4bdd4] lg:flex" aria-hidden>
                <span className="inline-block h-4 w-[2px] animate-pulse rounded-full bg-[#f7941d]" />
                Scroll to fly the route
              </p>
            </div>
          </div>

          <div style={{ height: `${SVH.dive}svh` }} />

          <section aria-labelledby="welcome-features">
            <h2 id="welcome-features" className="sr-only">
              What Gadaboo does
            </h2>
            {FEATURES.map((f, i) => {
              // Two legs to a card; the last card has the last leg to itself.
              const first = i * 2 + 1;
              const lastLeg = Math.min(i * 2 + 2, LEGS);
              const a = SAMPLE[first - 1]!;
              const b = SAMPLE[lastLeg]!;
              // The countries this card's legs land in; the first card also has Japan's exit stamp.
              const codes = SAMPLE.slice(i === 0 ? 0 : first, lastLeg + 1).map((s) => s.code);
              const layout = stampSpots(codes.length);
              return (
                <div key={f.title} className={`${left} flex items-end pb-[8svh] lg:items-center lg:pb-0`} style={{ height: `${SVH.chapter}svh` }}>
                  <article
                    data-stamp-card
                    className="relative w-full max-w-[34rem] rounded-[14px] bg-white text-[#1f2b4d] shadow-[0_1px_2px_rgb(0_0_0/0.25),0_30px_60px_-28px_rgb(0_0_0/0.75)]"
                  >
                    <div className="px-6 pb-5 pt-5 sm:px-8 sm:pb-6 sm:pt-6">
                      <div className="flex items-center justify-between gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#5f6880]">
                        <span>
                          <Tab />
                          {first === lastLeg ? `Leg ${String(first).padStart(2, "0")}` : `Legs ${String(first).padStart(2, "0")}–${String(lastLeg).padStart(2, "0")}`}
                        </span>
                        <span>
                          {a.code} → {b.code}
                        </span>
                      </div>
                      <h3 className="mt-3 max-w-[13ch] font-sans text-[2.1rem] font-bold leading-[1.02] tracking-tight sm:text-[2.75rem]">{f.title}</h3>
                      <p className="mt-3 max-w-[30rem] text-[17px] leading-relaxed text-[#4f5872] sm:text-lg">{f.body}</p>
                    </div>
                    {/* The tear line of the pass, punched out at both ends in the stage's navy. */}
                    <div className="relative border-t-2 border-dashed border-[#dfe1e6]">
                      <span className="absolute -left-3 -top-3 h-6 w-6 rounded-full bg-[#1c2747]" />
                      <span className="absolute -right-3 -top-3 h-6 w-6 rounded-full bg-[#1c2747]" />
                    </div>
                    {/* A strip of passport page, stamped by each country these legs land in. */}
                    <div className="relative mx-5 mb-4 mt-3 h-[6.75rem] sm:mx-7 sm:h-[8.25rem]">
                      {codes.map((code, k) => {
                        const spot = layout[k];
                        const entry = STAMPS[code];
                        if (!spot || !entry) return null;
                        return (
                          <div
                            key={code}
                            className="stamp pointer-events-none absolute"
                            style={{
                              left: `${spot.x}%`,
                              top: `${spot.y}%`,
                              width: `${spot.w}%`,
                              ["--tilt" as string]: `${spot.tilt}deg`,
                              ["--press" as string]: `${k * 260}ms`,
                            }}
                          >
                            <div className="stamp-ink">{entry.stamp}</div>
                          </div>
                        );
                      })}
                    </div>
                  </article>
                </div>
              );
            })}
          </section>

          <div className={`${left} flex flex-col justify-end pb-[16svh] lg:pb-[26svh]`} style={{ height: `${SVH.final}svh` }}>
            <div className="max-w-lg">
              <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#b4bdd4]">
                <Tab />
                {SAMPLE.length} stops · {LEGS} legs · {km(TOTAL_KM)} km
              </div>
              <h2 className="mt-3 font-sans text-3xl font-bold leading-[1.05] tracking-tight text-white sm:text-5xl">Every decision the group makes, in one plan.</h2>
              <p className="mt-4 max-w-md text-[15px] leading-relaxed text-[#d3d8e6] [text-shadow:0_1px_12px_rgb(21_29_54)]">
                Routes, ideas, bookings and the budget stay together, and everyone on the trip sees the same plan.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
                <a href="#sign-in" className="inline-flex items-center rounded-lg bg-[#f7941d] px-5 py-3 text-sm font-semibold text-[#1f2b4d] transition-colors hover:bg-[#ffa940]">
                  Start planning
                </a>
                <Link href="/guide" className="font-medium text-[#8cb8ff] underline-offset-4 hover:underline">
                  How Gadaboo works
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="mx-auto mt-12 flex max-w-6xl flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-line px-4 pt-6 text-sm text-ink-soft sm:px-6">
        <Link href="/guide" className="font-medium text-sky underline-offset-4 hover:underline">
          How Gadaboo works
        </Link>
        <span aria-hidden className="text-ink-faint">
          ·
        </span>
        <Link href="/data" className="font-medium text-sky underline-offset-4 hover:underline">
          Where the places come from
        </Link>
      </footer>
    </main>
  );
}
