"use client";

import { shortDate } from "@gadaboo/rules";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { canAutoPlan, draftSummary, EMPTY_DRAFT, loadDraft, saveDraft, type SignupDraft } from "@/lib/signup-draft";
import { localToday } from "@/lib/local-date";
import { PassportCover, PassportPage } from "./passport";
import { STAMPS } from "./passport-stamps";
import { RouteGlobe, whenIdle, type GlobeStop } from "./route-globe";
import { Flaps } from "./shell";
import { AirportField, GroupField, PlacesField, SIGNUP_STEPS, StepLabel, WhenFields } from "./signup-steps";
import { TryIt } from "./try-it";
import { Button, buttonClass } from "./ui";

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
const MODE_NAME: Record<string, string> = { flight: "Flight", hsr: "High-speed rail", train: "Sleeper train", road: "Road", boat: "Ferry" };

/** A sample stop this close to home is home: the route doesn't fly there as well. */
const SAME_PLACE_KM = 500;

/**
 * The stops the globe flies. With nowhere to start from, the sample trip as it is. Once someone has said where they
 * are based, the trip starts there instead: it leaves home, takes the sample's cities in order going west (so the
 * loop still runs once round the world) and lands back at home.
 */
export function planRoute(home: GlobeStop | null): GlobeStop[] {
  if (!home) return SAMPLE;
  const at = toVec(home.lon, home.lat);
  const west = (lon: number) => (((home.lon - lon) % 360) + 360) % 360;
  const rest = SAMPLE.filter((s) => distanceKm(at, toVec(s.lon, s.lat)) > SAME_PLACE_KM)
    .sort((a, b) => west(a.lon) - west(b.lon))
    .map((s) => ({ ...s, mode: "flight" }));
  return [{ code: home.code, name: home.name, lat: home.lat, lon: home.lon }, ...rest, { code: home.code, name: home.name, lat: home.lat, lon: home.lon, mode: "flight", label: false }];
}

/** A route with what the scene needs worked out once: where each stop is on the sphere and how long each leg is. */
export interface FlightPlan {
  stops: GlobeStop[];
  vecs: Vec3[];
  legKm: number[];
  totalKm: number;
  legs: number;
  /** The route starts and ends where the person is based. */
  fromHome: boolean;
}
export function flightPlan(home: GlobeStop | null): FlightPlan {
  const stops = planRoute(home);
  const vecs = stops.map((s) => toVec(s.lon, s.lat));
  const legKm = vecs.slice(1).map((v, i) => distanceKm(vecs[i]!, v));
  return { stops, vecs, legKm, totalKm: legKm.reduce((a, b) => a + b, 0), legs: stops.length - 1, fromHome: Boolean(home) };
}

/** The departures board's rows: one per leg of the route. */
const TIMES = ["08:40", "10:15", "02:30", "09:05", "13:50", "11:20", "17:45", "06:55", "21:10"];
const departures = (plan: FlightPlan) =>
  plan.stops.slice(1).map((s, i) => ({
    time: TIMES[i % TIMES.length]!,
    dest: s.name,
    via: `${MODE_NAME[s.mode ?? "flight"] ?? "Flight"} TR ${String(102 + i * 17).padStart(3, "0")}`,
  }));

/**
 * Which stamps each sign-up card collects: the countries its share of the route lands in. Home has no stamp (nobody
 * is stamped into their own country), and without a home the first card also has the first stop's exit stamp.
 */
export function stampCodes(plan: FlightPlan, cards: number): string[][] {
  const out: string[][] = Array.from({ length: cards }, () => []);
  plan.stops.forEach((s, i) => {
    if (plan.fromHome && (i === 0 || i === plan.stops.length - 1)) return;
    if (!STAMPS[s.code]) return;
    const card = i === 0 ? 0 : Math.min(cards - 1, Math.floor(((i - 0.5) / plan.legs) * cards));
    out[card]!.push(s.code);
  });
  return out;
}

/*
 * The scroll. The globe stays pinned while the page scrolls over it, and every beat is a window of the stage's
 * progress (0 at its top, 1 when its last screen is reached). The blocks of copy are sized in svh to match.
 */
const SVH = { hero: 100, dive: 50, chapter: 120, final: 150 };
/** The sign-up steps that scroll past while the route draws: where to, when, and who. */
const CHAPTERS = 3;
const TOTAL_SVH = SVH.hero + SVH.dive + CHAPTERS * SVH.chapter + SVH.final;
/** Progress at the moment the page has scrolled `svh` down. */
const at = (svh: number) => svh / (TOTAL_SVH - 100);
// 0–30svh      the hero: the globe turns on its own behind the pitch
// 30–140svh    the camera dives onto the first stop: home, once someone has said where that is
// 120–480svh   the route draws itself while the sign-up steps scroll past, the camera riding the traveller
// 480–560svh   the camera pulls back, and the globe turns slowly so the whole loop round the world comes past
const ROUTE_END = SVH.hero + SVH.dive + CHAPTERS * SVH.chapter - 30;
const BEATS = { dive: [at(30), at(140)], light: [at(100), at(135)], route: [at(120), at(ROUTE_END)], pull: [at(ROUTE_END), 1] } as const;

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
 * turned by itself since the camera pulled back. `homeMix` runs from 0 to 1 after someone picks where they are based:
 * the opening globe stops turning by itself, comes round to face their city and lights it.
 */
function scene(p: number, time: number, wide: boolean, plan: FlightPlan, spin = 0, homeMix = 0): Scene {
  const shot = (k: keyof typeof SHOTS) => SHOTS[k][wide ? "wide" : "narrow"];
  const { vecs, legs } = plan;
  const route = range(p, ...BEATS.route) * legs;
  const leg = Math.min(legs - 1, Math.floor(route));
  const t = easeInOutCubic(clamp(route - leg));
  const drawn = route >= legs ? legs : leg + t;
  // The camera rides the traveller, a little south of it so the arc above has room.
  const rider = toLonLat(slerp(vecs[leg]!, vecs[leg + 1]!, t));
  const look = { lon: rider.lon, lat: rider.lat - 6 };
  // Long hauls pull the camera back mid-air, so both ends of an ocean crossing come into view.
  const span = Math.min(1, angleBetween(vecs[leg]!, vecs[leg + 1]!) / 0.9);
  const routeCam: Cam = { ...shot("route"), ...look, radius: shot("route").radius * (1 - 0.5 * Math.sin(Math.PI * t) * span) };
  const first = plan.stops[0]!;
  const turning: Cam = { ...shot("hero"), lon: 112 + time * 6, lat: 14 };
  // Facing home, a little closer, swaying slowly so the globe is never quite still.
  const facingHome: Cam = { ...shot("hero"), lon: first.lon + 5 * Math.sin(time * 0.22), lat: clamp(first.lat - 8, -55, 55), radius: shot("hero").radius * (wide ? 1.3 : 1.1) };
  const heroCam = plan.fromHome ? mixCam(turning, facingHome, homeMix) : turning;
  const finalCam: Cam = { ...shot("final"), lon: (plan.fromHome ? first.lon : FINAL_LOOK.lon) + spin, lat: plan.fromHome ? clamp(first.lat, 10, 45) : FINAL_LOOK.lat };
  const dive = easeInOutCubic(range(p, ...BEATS.dive));
  const pull = easeInOutCubic(range(p, ...BEATS.pull));
  const cam = mixCam(mixCam(heroCam, routeCam, dive), finalCam, pull);
  const firstLit = Math.max(plan.fromHome ? homeMix : 0, smoothstep(range(p, ...BEATS.light)));
  const lit = plan.stops.map((_, i) => (i === 0 ? firstLit : clamp((drawn - i + 0.25) * 4)));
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
function DeparturesBoard({ leg, plan }: { leg: number; plan: FlightPlan }) {
  const all = useMemo(() => departures(plan), [plan]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (leg >= 0 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => setTick((s) => s + 1), 3600);
    return () => window.clearInterval(t);
  }, [leg]);
  const start = leg >= 0 ? leg : tick;
  // Following the route, the board runs out at the last stop; ticking by itself, it goes round.
  const rows = leg >= 0 ? all.slice(leg, leg + 3) : [0, 1, 2].map((i) => all[(start + i) % all.length]!);
  return (
    <div className="flaps-pass rounded-2xl border border-white/10 bg-[#0d0d0d]/90 p-4 text-[#a3a3a3] shadow-[0_1px_2px_rgb(0_0_0/0.25),0_18px_40px_-22px_rgb(0_0_0/0.7)]" data-testid="departures-board">
      <div className="mb-2.5 grid grid-cols-[4.6rem_minmax(0,1fr)_auto] gap-2 border-b border-white/10 pb-2 font-mono text-[10px] uppercase tracking-[0.18em]">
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

const km = (n: number) => Math.round(n).toLocaleString("en-US");
const coord = (v: Vec3) => {
  const { lon, lat } = toLonLat(v);
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
};

/**
 * The pinned globe and the loop that drives it. One animation frame per screen refresh reads how far the stage has
 * scrolled, eases the camera towards where the scroll says it should be, draws the globe and writes the readouts
 * straight onto their elements; React only hears about it when the leg changes, for the departures board. The route
 * can change under it (someone picks where they are based): the loop takes the new one on its next frame.
 */
function useGlobeStage(plan: FlightPlan) {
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
  const planRef = useRef(plan);
  planRef.current = plan;

  // The globe starts once the page has painted and the browser has an idle moment, and only once the stage is on
  // screen (it is hidden while the app checks whether someone is signed in, and may never be shown).
  useEffect(() => {
    function startGlobe(): (() => void) | undefined {
      const section = stage.current;
      const box = pin.current;
      if (!section || !box || !back.current || !land.current || !front.current) return;
      const cards = [...section.querySelectorAll<HTMLElement>("[data-stamp-card]")];
      let flying = planRef.current;
      let globe: RouteGlobe;
      try {
        globe = new RouteGlobe(back.current, land.current, front.current, flying.stops);
      } catch {
        // No globe and no loop to press the stamps: show them where they lie.
        cards.forEach((el) => el.setAttribute("data-stamped", ""));
        return;
      }
      globe.loadLand({ light: true });
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      // The same test as the stylesheet's lg breakpoint, so the camera and the layout always agree.
      const wideQuery = window.matchMedia?.("(min-width: 1024px)");
      let wide = wideQuery?.matches ?? true;
      const onWide = (e: MediaQueryListEvent) => (wide = e.matches);
      wideQuery?.addEventListener("change", onWide);
      // One svh in pixels (the pinned box is 100svh tall), and the opening block's real height, which grows past
      // 100svh when the pitch and the first question don't fit on a short screen.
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
      // Off screen or in a background tab the loop sleeps (no frames at all), and wakes when the stage comes back.
      let onScreen = true;
      const seen = new IntersectionObserver(([e]) => {
        onScreen = e?.isIntersecting ?? true;
        wake();
      });
      seen.observe(section);
      document.addEventListener("visibilitychange", wake);
      // While someone types in a field, or for a moment after they press a link or a button, the globe holds still and
      // draws only what the scroll or the route changes, so their keys and taps aren't queued behind its frames.
      let typing = false;
      let quietUntil = 0;
      const onFocusIn = (e: FocusEvent) => {
        typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
      };
      const onFocusOut = () => (typing = false);
      const onPress = (e: PointerEvent) => {
        if (e.target instanceof Element && e.target.closest("a, button")) quietUntil = performance.now() + 2000;
      };
      document.addEventListener("focusin", onFocusIn);
      document.addEventListener("focusout", onFocusOut);
      document.addEventListener("pointerdown", onPress, true);

      let cam: Scene | null = null;
      let last = performance.now();
      // When the route last came to start from someone's home; the globe takes a moment to come round to it.
      let homeSince = flying.fromHome ? last : 0;
      // Degrees the finished globe has turned by itself; it turns only once the camera has pulled back.
      let spin = 0;
      let shownLeg = -2;
      // What the last drawn frame was drawn from, to skip frames that would come out the same.
      let drawnFrom = { p: Number.NaN, revision: -1, wide };
      let tick = 0;
      const written = { leg: "", coord: "", km: "", stops: "", bars: -1, hud: -1, dim: -1, stamped: -1 };
      let raf = 0;
      let clock = reduced ? 0 : performance.now() / 1000;
      function wake() {
        if (!raf && onScreen && !document.hidden) raf = requestAnimationFrame(frame);
      }
      const frame = (now: number) => {
        raf = 0;
        if (!onScreen || document.hidden) return;
        raf = requestAnimationFrame(frame);
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        // A new route: hand it to the globe, and draw this frame whatever else is true.
        let changed = false;
        if (planRef.current !== flying) {
          flying = planRef.current;
          globe.setStops(flying.stops);
          if (flying.fromHome) homeSince = now;
          written.bars = -1;
          changed = true;
        }
        const still = reduced || typing || now < quietUntil;
        // Every measurement first, before anything is written, so the browser lays the page out once a frame.
        const scrolled = -section.getBoundingClientRect().top;
        const line = window.innerHeight * 0.66;
        const cardTops = cards.map((el) => el.getBoundingClientRect().top);

        // Progress in the beats' own unit: the opening block counts as 100svh however tall it really is.
        const inSvh = scrolled < heroH ? (Math.max(0, scrolled) / heroH) * SVH.hero : SVH.hero + (scrolled - heroH) / svh;
        const p = clamp(inSvh / (TOTAL_SVH - 100));
        if (!still) clock = now / 1000;
        const time = clock;
        if (!still) spin = (spin + dt * 7 * easeInOutCubic(range(p, ...BEATS.pull))) % 360;
        const homeMix = !flying.fromHome ? 0 : reduced ? 1 : easeInOutCubic(clamp((now - homeSince) / 1800));
        const target = scene(p, time, wide, flying, spin, homeMix);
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
        const same = !changed && p === drawnFrom.p && globe.revision === drawnFrom.revision && wide === drawnFrom.wide;
        const settled =
          Math.abs(lonDelta(cam.lon, target.lon)) < 0.05 && Math.abs(cam.lat - target.lat) < 0.05 && Math.abs(cam.radius - target.radius) < 0.001 && Math.abs(cam.drawn - target.drawn) < 0.001;
        const moving = !settled || homeMix < 1;
        if (same && (still ? !moving : settled && tick++ % 2)) return;
        drawnFrom = { p, revision: globe.revision, wide };
        globe.draw({ ...cam, ghost: 1, time });

        // The readouts, written only when they change.
        const { stops, vecs, legKm, legs } = flying;
        const drawn = Math.min(cam.drawn, legs);
        const i = Math.min(legs - 1, Math.floor(drawn));
        const frac = clamp(drawn - i);
        const from = stops[i]!;
        const to = stops[i + 1]!;
        const legLine = `Leg ${String(i + 1).padStart(2, "0")}/${String(legs).padStart(2, "0")} · ${from.code} → ${to.code} · ${MODE_NAME[to.mode ?? "flight"] ?? "Flight"}`;
        const flown = legKm.slice(0, i).reduce((a, b) => a + b, 0) + (legKm[i] ?? 0) * frac;
        const where = coord(slerp(vecs[i]!, vecs[i + 1]!, frac));
        const lit = cam.lit.filter((v) => v > 0.5).length;
        if (legText.current && written.leg !== legLine) legText.current.textContent = written.leg = legLine;
        if (coordText.current && written.coord !== where) coordText.current.textContent = written.coord = where;
        const kmLine = km(flown);
        if (kmText.current && written.km !== kmLine) kmText.current.textContent = written.km = kmLine;
        // Home is one stop, though the route both leaves it and lands back on it.
        const places = stops.filter((st) => st.label !== false).length;
        const stopsLine = `${Math.min(lit, places)}/${places}`;
        if (stopsText.current && written.stops !== stopsLine) stopsText.current.textContent = written.stops = stopsLine;
        const done = drawn >= legs - 0.001 ? legs : i;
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
      wake();
      return () => {
        cancelAnimationFrame(raf);
        wideQuery?.removeEventListener("change", onWide);
        document.removeEventListener("visibilitychange", wake);
        document.removeEventListener("focusin", onFocusIn);
        document.removeEventListener("focusout", onFocusOut);
        document.removeEventListener("pointerdown", onPress, true);
        sizes.disconnect();
        seen.disconnect();
        globe.dispose();
      };
    }

    const section = stage.current;
    if (!section) return;
    let stop: (() => void) | undefined;
    // A browser that can't say what is on screen starts it at once.
    if (typeof IntersectionObserver === "undefined") {
      stop = startGlobe();
      return () => stop?.();
    }
    let cancelIdle: (() => void) | undefined;
    const shown = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting || stop || cancelIdle) return;
      cancelIdle = whenIdle(() => {
        shown.disconnect();
        stop = startGlobe();
      });
    });
    shown.observe(section);
    return () => {
      shown.disconnect();
      cancelIdle?.();
      stop?.();
    };
  }, []);

  return { stage, pin, hero, back, land, front, hud, legText, coordText, kmText, stopsText, bars, leg };
}

/** The sign-up answers, kept on this device as they are given, and read back when the page opens again. */
function useSignupDraft(): [SignupDraft, (patch: Partial<SignupDraft>) => void] {
  const [draft, setDraft] = useState<SignupDraft>(EMPTY_DRAFT);
  const changed = useRef(false);
  useEffect(() => {
    const kept = loadDraft();
    if (kept) setDraft(kept);
  }, []);
  useEffect(() => {
    if (changed.current) saveDraft(draft);
  }, [draft]);
  const update = (patch: Partial<SignupDraft>) => {
    changed.current = true;
    setDraft((d) => ({ ...d, ...patch }));
  };
  return [draft, update];
}

/** Scrolls a sign-up step to the middle of the screen and puts the cursor in its first field. */
function goToStep(step: number) {
  const el = document.getElementById(`signup-step-${Math.min(step, SIGNUP_STEPS)}`);
  if (!el) return;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  // A step taller than the screen (the account card on a small one) starts at the top, so its heading is in view.
  const tall = el.getBoundingClientRect().height > window.innerHeight * 0.92;
  el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: tall ? "start" : "center" });
  el.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
}

/**
 * One sign-up step as it scrolls over the globe: the question, then a spread of the person's passport, which the
 * countries this part of the route lands in stamp as the card comes up the screen.
 */
function StepCard({
  step,
  title,
  body,
  next,
  codes,
  iso,
  countryName,
  children,
}: {
  step: number;
  title: string;
  body: string;
  /** What the button that moves on says. */
  next: string;
  codes: string[];
  iso: string | null;
  countryName: string | null;
  children: ReactNode;
}) {
  const layout = stampSpots(codes.length);
  return (
    <article
      id={`signup-step-${step}`}
      data-stamp-card
      aria-labelledby={`signup-step-${step}-title`}
      className="relative w-full max-w-[34rem] rounded-2xl border border-white/10 bg-[#0c0c0c]/92 shadow-[0_1px_2px_rgb(0_0_0/0.25),0_30px_60px_-28px_rgb(0_0_0/0.85)] backdrop-blur-md"
    >
      <div className="px-5 pb-5 pt-5 sm:px-7 sm:pt-6">
        <StepLabel step={step} />
        <h3 id={`signup-step-${step}-title`} className="title mt-3 text-[1.9rem] leading-[1.05] text-white sm:text-[2.4rem]">
          {title}
        </h3>
        <p className="mt-2 max-w-[30rem] text-[15px] leading-relaxed text-ink-soft">{body}</p>
        <div className="mt-4">{children}</div>
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button variant="primary" className="h-11 px-5" onClick={() => goToStep(step + 1)}>
            {next}
          </Button>
          <span className="text-xs text-ink-faint">You can change any of this later.</span>
        </div>
      </div>
      {/* The passport: its cover, and the visa page this part of the trip stamps. */}
      <div className="flex items-end gap-3 px-5 pb-5 sm:px-7 sm:pb-6" data-testid="passport-spread">
        <PassportCover iso={iso} countryName={countryName} className="w-[4.6rem] shrink-0 -rotate-3 drop-shadow-[0_8px_14px_rgb(0_0_0/0.6)] sm:w-[5.6rem]" />
        <PassportPage iso={iso} countryName={countryName} page={5 + step * 2} className="h-[6.75rem] min-w-0 flex-1 sm:h-[8.25rem]">
          <div className="absolute inset-x-2 bottom-1 top-4">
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
                    // A little smaller than the spot allows, so a round stamp fits the page's height too.
                    width: `${spot.w * 0.84}%`,
                    ["--tilt" as string]: `${spot.tilt}deg`,
                    ["--press" as string]: `${k * 260}ms`,
                  }}
                >
                  <div className="stamp-ink">{entry.stamp}</div>
                </div>
              );
            })}
          </div>
        </PassportPage>
      </div>
    </article>
  );
}

/**
 * The welcome page for someone signed out: a sign-up in five steps, set over a globe in a starfield pinned behind
 * the page. The first screen keeps the pitch and asks where they are based; the globe comes round to that city, and
 * the passport on the later steps becomes their country's. Scrolling dives onto home and flies a sample trip west
 * round the world and back, the camera riding the plane, while the next steps ask where the group wants to go, when
 * and how many are going, each stamped with the countries its flights land in. At the end the camera pulls back, the
 * globe turns to show the whole loop, and the last step makes the account (the card passed in as `children`). The
 * answers wait on this device; once they are in, Gadaboo makes the first trip from them and starts planning it (or,
 * with too little to plan from, the new-trip form opens with them filled in).
 */
export function Welcome({ children, signIn }: { children: ReactNode; signIn?: ReactNode }) {
  usePageTitle("Plan the big trip together");
  const [draft, update] = useSignupDraft();
  const home = draft.home;
  const homeStop = useMemo<GlobeStop | null>(
    () => (home ? { code: home.airport.code, name: home.city.name, lat: home.city.lat, lon: home.city.lon } : null),
    [home],
  );
  const plan = useMemo(() => flightPlan(homeStop), [homeStop]);
  const g = useGlobeStage(plan);
  const stamps = useMemo(() => stampCodes(plan, CHAPTERS), [plan]);
  const iso = home?.city.countryIso ?? null;
  const countryName = home?.city.countryName ?? null;
  const summary = draftSummary(draft, shortDate);
  const last = plan.stops.at(-1)!;
  const left = "mx-auto w-full max-w-6xl px-4 sm:px-6";
  return (
    <main className="night pb-16">
      {/* The stamps wait above the page from the first paint (see the stylesheet); without a script they are simply
          there. */}
      <section ref={g.stage} className="relative bg-black text-[#a3a3a3]" aria-label="Gadaboo" data-armed="">
        <noscript>
          <style>{"[data-armed] [data-stamp-card] .stamp-ink { opacity: 0.92 !important; transform: none !important; }"}</style>
        </noscript>
        <p className="sr-only">
          A globe turns as you scroll and draws a sample trip round the world{plan.fromHome ? `, starting and ending in ${plan.stops[0]!.name}` : ` from ${plan.stops[0]!.name} to ${last.name}`}, one flight at a time.
        </p>
        {/* The pinned stage: everything the scroll moves. Decorative; what it says is in the copy that scrolls over it. */}
        <div ref={g.pin} className="sticky top-0 h-svh overflow-hidden bg-black" aria-hidden>
          <div className="globe-in absolute inset-0 opacity-[var(--globe-dim,1)]">
            <canvas ref={g.back} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.land} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.front} className="absolute inset-0 h-full w-full" />
          </div>
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_60%,rgb(0_0_0/0.6)_100%)]" />

          <div ref={g.hud} className="absolute inset-0 opacity-0">
            <div className="absolute right-4 top-4 w-[min(22rem,calc(100%-2rem))] text-right sm:right-6 sm:top-6">
              <div className="mt-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-white">
                <span ref={g.legText} />
              </div>
              <div className="mt-0.5 font-mono text-[10px] tracking-[0.12em] text-[#a3a3a3] tabular-nums">
                <span ref={g.coordText} />
              </div>
              <span ref={g.bars} className="ml-auto mt-2.5 flex w-40 gap-1">
                {Array.from({ length: plan.legs }, (_, i) => (
                  <span key={i} className="h-1 flex-1 rounded-full bg-white/15 transition-colors data-[on]:bg-[#f7941d]" />
                ))}
              </span>
            </div>
            <div className="absolute bottom-5 right-4 hidden w-[22rem] lg:right-6 lg:block">
              <DeparturesBoard leg={g.leg} plan={plan} />
            </div>
            <div className="absolute bottom-5 right-[25rem] hidden lg:block">
              <div className="font-mono text-[10px] uppercase tracking-[0.18em]">Distance travelled</div>
              <div className="mt-0.5 text-3xl font-bold leading-none tracking-tight text-white tabular-nums">
                <span ref={g.kmText}>0</span>
                <span className="ml-1.5 font-mono text-[11px] font-normal tracking-[0.14em] text-[#a3a3a3]">/ {km(plan.totalKm)} km</span>
              </div>
              <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em]">
                Stops reached <span ref={g.stopsText} className="font-semibold text-[#f7941d] tabular-nums" />
              </div>
            </div>
          </div>
        </div>

        {/* The copy, scrolling over the pinned globe. */}
        <div className="relative" style={{ marginTop: "-100svh" }}>
          <div ref={g.hero} className={`${left} flex flex-col pb-10 pt-5`} style={{ minHeight: `${SVH.hero}svh` }}>
            {/* Someone coming back signs in from the top corner, without answering anything. */}
            {signIn ? (
              <p className="text-right text-sm text-[#e5e5e5] [text-shadow:0_1px_10px_rgb(0_0_0)]" data-testid="welcome-returning">
                Been here before? {signIn}
              </p>
            ) : null}
            <div className="rise my-auto max-w-xl space-y-5 py-6">
              <h1 className="text-4xl leading-[1.04] text-white sm:text-5xl lg:text-[3.5rem]">
                Plan the big trip with your{" "}
                <span className="relative whitespace-nowrap">
                  whole group
                  <svg viewBox="0 0 200 12" preserveAspectRatio="none" className="absolute -bottom-1.5 left-0 h-2.5 w-full text-[#f7941d]" aria-hidden>
                    <path d="M2 9C50 3 140 2 198 7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                  </svg>
                </span>
                .
              </h1>
              <p className="max-w-md text-[15px] leading-relaxed text-[#d4d4d4] [text-shadow:0_1px_12px_rgb(0_0_0)]">
                Tell Gadaboo where the group wants to go and when, and it drafts a route for everyone. Gadaboo takes your taste into account: everyone votes on ideas, and it keeps an eye on visa days, fixed-date events, bookings and the budget.
              </p>
              {/* A whole trip in one tap, before any question: the sample's shared page, drawn on the server. A plain
                  link, so it works before the page's script has loaded; not prefetched, so it doesn't count a view
                  or compete with the first screen for the connection. */}
              <Link
                href="/sample"
                prefetch={false}
                className={buttonClass({ variant: "board" }, "h-11 gap-2 rounded-full border-white/25 bg-black/55 px-5 text-white backdrop-blur-md hover:border-white/60 hover:text-white")}
                data-testid="welcome-sample"
              >
                Look around a sample trip
                <span aria-hidden>→</span>
              </Link>
              {/* Step 1, straight after the pitch at every width, so signing up starts on the first screen. */}
              <form
                id="signup-step-1"
                aria-labelledby="signup-step-1-title"
                className="max-w-md scroll-mt-6 rounded-2xl border border-white/10 bg-[#0c0c0c]/88 p-5 shadow-[0_1px_2px_rgb(0_0_0/0.25),0_24px_50px_-28px_rgb(0_0_0/0.8)] backdrop-blur-md"
                data-testid="welcome-sign-up"
                onSubmit={(e) => {
                  e.preventDefault();
                  goToStep(2);
                }}
              >
                <StepLabel step={1} lead="Free account" />
                <h2 id="signup-step-1-title" className="mt-2.5 text-xl font-semibold leading-snug text-white">
                  Start here: where are you based?
                </h2>
                <div className="mt-3">
                  <AirportField id="signup-home" value={home} onChange={(h) => update({ home: h })} />
                </div>
                {home ? (
                  <div className="mt-3.5 flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-2.5" data-testid="home-passport" aria-live="polite">
                    <PassportCover iso={iso} countryName={countryName} className="w-11 shrink-0 -rotate-3" />
                    <p className="min-w-0 text-sm leading-snug text-ink-soft">
                      <span className="block font-semibold text-white">
                        Your trips start in {home.city.name}, {home.city.countryName}.
                      </span>
                      That&apos;s your passport on the next steps, and the route on the globe now leaves from {home.airport.code}.
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-ink-faint">It sets where your trips fly from, and whose passport collects the stamps as you scroll.</p>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button type="submit" variant="primary" className="h-11 px-5">
                    {home ? "Next: where to" : "Continue"}
                  </Button>
                  <span className="text-xs text-ink-faint">Five quick steps. No card needed.</span>
                </div>
              </form>
              <p className="hidden items-center gap-2.5 pt-1 font-mono text-[10px] uppercase tracking-[0.2em] text-[#a3a3a3] lg:flex" aria-hidden>
                <span className="inline-block h-4 w-[2px] animate-pulse rounded-full bg-[#f7941d]" />
                Or scroll to fly the route
              </p>
            </div>
          </div>

          <div style={{ height: `${SVH.dive}svh` }} />

          <section aria-labelledby="welcome-steps">
            <h2 id="welcome-steps" className="sr-only">
              Set up your first trip
            </h2>
            {[
              <StepCard key={2} step={2} title="Where does the group want to go?" body="Cities, whole countries, or both. Gadaboo drafts a route through them and everyone votes on what to do there." next="Next: when" codes={stamps[0] ?? []} iso={iso} countryName={countryName}>
                <PlacesField id="signup-places" value={draft.places} onChange={(places) => update({ places })} />
              </StepCard>,
              <StepCard key={3} step={3} title="When are you going?" body="Gadaboo fits the route to your dates and checks visa days and fixed-date events against them." next="Next: who's coming" codes={stamps[1] ?? []} iso={iso} countryName={countryName}>
                <WhenFields id="signup-when" startDate={draft.startDate} latestReturn={draft.latestReturn} onChange={update} />
              </StepCard>,
              <StepCard key={4} step={4} title="Who's coming?" body="The budget, the bookings and who owes whom are worked out for the whole group." next="Last step: your account" codes={stamps[2] ?? []} iso={iso} countryName={countryName}>
                <GroupField id="signup-group" value={draft.travellers} onChange={(travellers) => update({ travellers })} />
              </StepCard>,
            ].map((card) => (
              <div key={card.key} className={`${left} flex items-end pb-[8svh] lg:items-center lg:pb-0`} style={{ minHeight: `${SVH.chapter}svh` }}>
                {card}
              </div>
            ))}
          </section>

          {/* Step 5: the account. The camera has pulled back and the whole loop turns behind it. */}
          <div className={`${left} flex flex-col justify-end pb-[12svh] lg:pb-[16svh]`} style={{ minHeight: `${SVH.final}svh` }}>
            <div id="signup-step-5" className="max-w-md scroll-mt-6">
              <StepLabel step={5} />
              <h2 className="title mt-3 text-3xl leading-[1.05] text-white sm:text-[2.6rem]">Last step: make it yours.</h2>
              <p className="mt-3 text-[15px] leading-relaxed text-[#d4d4d4] [text-shadow:0_1px_12px_rgb(0_0_0)]">
                {canAutoPlan(draft, localToday())
                  ? "Create your account and Gadaboo makes your first trip from this and starts drafting the route:"
                  : summary.length
                    ? "Create your account and your first trip opens with this filled in:"
                    : "Create your account and Gadaboo starts on your first trip. Routes, ideas, bookings and the budget stay together, and everyone sees the same plan."}
              </p>
              {summary.length ? (
                <ul className="mt-3 flex flex-wrap gap-1.5" data-testid="signup-summary">
                  {summary.map((line) => (
                    <li key={line} className="rounded-full border border-white/15 bg-black/60 px-3 py-1 text-sm text-white">
                      {line}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div id="sign-in" className="mt-5 scroll-mt-6" data-testid="welcome-sign-in">
                {children}
              </div>
              <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
                <a href="#try-it" className="font-medium text-[#8cb8ff] underline-offset-4 hover:underline">
                  Try it first
                </a>
                <Link href="/guide" className="font-medium text-[#8cb8ff] underline-offset-4 hover:underline">
                  How Gadaboo works
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      <TryIt />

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
