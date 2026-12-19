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
import { RouteGlobe, whenIdle, type GlobeStop } from "./route-globe";
import { Flaps } from "./shell";
import { AirportField, GroupField, PlacesField, SIGNUP_STEPS, WhenFields } from "./signup-steps";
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

/*
 * The timeline the scene runs along, from the opening globe (0) to the pulled-back loop (1). Every beat is a window
 * of it, measured in the units it was first laid out in: screens of a scroll, in svh. The sign-up steps sit on it
 * (stepProgress) and the globe flies along it from one to the next.
 */
const SVH = { hero: 100, dive: 50, chapter: 120, final: 150 };
/** The sign-up steps asked while the route draws: where to, when, and who. */
const CHAPTERS = 3;
const TOTAL_SVH = SVH.hero + SVH.dive + CHAPTERS * SVH.chapter + SVH.final;
/** The point on the timeline `svh` in. */
const at = (svh: number) => svh / (TOTAL_SVH - 100);
// 0–30svh      the hero: the globe turns on its own behind the pitch
// 30–140svh    the camera dives onto the first stop: home, once someone has said where that is
// 120–480svh   the route draws itself stop by stop, the camera riding the traveller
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

const km = (n: number) => Math.round(n).toLocaleString("en-US");
const coord = (v: Vec3) => {
  const { lon, lat } = toLonLat(v);
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
};


/**
 * Where on the timeline each sign-up step stands. The first is the opening globe, turned to face home; the middle
 * three each sit on a stop of the route, spread evenly round it; the account is the pulled-back globe, the whole
 * loop turning behind it. Every step is a stop, and moving between them flies the legs in between.
 */
export function stepProgress(step: number, legs: number): number {
  if (step <= 0) return 0;
  if (step >= SIGNUP_STEPS - 1) return 1;
  const stop = Math.max(1, Math.min(legs - 1, Math.round((legs * step) / (SIGNUP_STEPS - 1))));
  return BEATS.route[0] + (stop / legs) * (BEATS.route[1] - BEATS.route[0]);
}
/** The stop a step sits on, for its dateline: home for the first and last, otherwise the city the route reached. */
export function stepStop(step: number, plan: FlightPlan): GlobeStop {
  if (step <= 0 || step >= SIGNUP_STEPS - 1) return plan.stops[step <= 0 ? 0 : plan.stops.length - 1]!;
  const stop = Math.max(1, Math.min(plan.legs - 1, Math.round((plan.legs * step) / (SIGNUP_STEPS - 1))));
  return plan.stops[stop]!;
}

/**
 * The globe and the loop that drives it. The step sets where on the timeline the scene should be; moving to another
 * step flies there over a second or a few, longer for more legs, the camera riding the plane from stop to stop. One
 * animation frame per screen refresh eases the camera towards the scene, draws the globe and writes the readouts
 * straight onto their elements; React only hears about it when the leg changes, for the departures board. The route
 * can change under it (someone picks where they are based): the loop takes the new one on its next frame.
 */
function useGlobeStage(plan: FlightPlan, step: number) {
  const pin = useRef<HTMLDivElement>(null);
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
  const stepRef = useRef(step);
  stepRef.current = step;

  // The globe starts once the page has painted and the browser has an idle moment, and only once the stage is on
  // screen (it is hidden while the app checks whether someone is signed in, and may never be shown).
  useEffect(() => {
    function startGlobe(): (() => void) | undefined {
      const box = pin.current;
      if (!box || !back.current || !land.current || !front.current) return;
      let flying = planRef.current;
      let globe: RouteGlobe;
      try {
        globe = new RouteGlobe(back.current, land.current, front.current, flying.stops);
      } catch {
        return;
      }
      globe.loadLand({ light: true });
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      // The same test as the stylesheet's lg breakpoint, so the camera and the layout always agree.
      const wideQuery = window.matchMedia?.("(min-width: 1024px)");
      let wide = wideQuery?.matches ?? true;
      const onWide = (e: MediaQueryListEvent) => (wide = e.matches);
      wideQuery?.addEventListener("change", onWide);
      const fit = () => {
        const r = box.getBoundingClientRect();
        globe.resize(r.width, r.height);
      };
      fit();
      const sizes = new ResizeObserver(fit);
      sizes.observe(box);
      // Off screen or in a background tab the loop sleeps (no frames at all), and wakes when the stage comes back.
      let onScreen = true;
      const seen = new IntersectionObserver(([e]) => {
        onScreen = e?.isIntersecting ?? true;
        wake();
      });
      seen.observe(box);
      document.addEventListener("visibilitychange", wake);
      // While someone types in a field, or for a moment after they press a link or a button, the globe's own slow
      // motion holds still, so their keys and taps aren't queued behind its frames. A flight to the next stop still
      // flies.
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
      // The flight between steps: where it set off from on the timeline, where it is going, when it left and for how long.
      let p = stepProgress(stepRef.current, flying.legs);
      let flight = { from: p, to: p, since: last, ms: 1 };
      let drawnFrom = { p: Number.NaN, revision: -1, wide };
      let tick = 0;
      const written = { leg: "", coord: "", km: "", stops: "", bars: -1, hud: -1, dim: -1 };
      let raf = 0;
      let clock = reduced ? 0 : last / 1000;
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
        // A new step (or the same step on a new route): fly from wherever the scene is now.
        const goal = stepProgress(stepRef.current, flying.legs);
        if (goal !== flight.to) {
          const legsAway = Math.abs(goal - p) / ((BEATS.route[1] - BEATS.route[0]) / flying.legs);
          flight = { from: p, to: goal, since: now, ms: reduced ? 1 : clamp(900 + legsAway * 650, 1400, 4200) };
        }
        p = lerp(flight.from, flight.to, easeInOutCubic(clamp((now - flight.since) / flight.ms)));

        const still = reduced || typing || now < quietUntil;
        if (!still) clock = now / 1000;
        const time = clock;
        if (!still) spin = (spin + dt * 7 * easeInOutCubic(range(p, ...BEATS.pull))) % 360;
        const homeMix = !flying.fromHome ? 0 : reduced ? 1 : easeInOutCubic(clamp((now - homeSince) / 1800));
        const target = scene(p, time, wide, flying, spin, homeMix);
        if (!cam || reduced) cam = target;
        else {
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
        // Nothing moved: with reduced motion or while held still the frame would be the same as the last, so skip it;
        // otherwise only the slow ambient motion is left, which needs half the frames.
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
        const legLine = `${from.code} → ${to.code} · ${MODE_NAME[to.mode ?? "flight"] ?? "Flight"}`;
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

    const box = pin.current;
    if (!box) return;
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
    shown.observe(box);
    return () => {
      shown.disconnect();
      cancelIdle?.();
      stop?.();
    };
  }, []);

  return { pin, back, land, front, hud, legText, coordText, kmText, stopsText, bars, leg };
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


/** Whether the screen is driven by touch, where moving the cursor into a field would pull the keyboard over the globe. */
const touchScreen = () => window.matchMedia?.("(pointer: coarse)").matches ?? false;

/** The questions, one to a stop. The first asks where home is, under the pitch; the last makes the account. */
const QUESTIONS = [
  { title: "Where are you based?", deck: "Your trips fly from here, and the route on the globe leaves from it." },
  { title: "Where does the group want to go?", deck: "Cities, whole countries, or both. Gadaboo drafts a route through them and everyone votes on what to do there." },
  { title: "When are you going?", deck: "Gadaboo fits the route to your dates and checks visa days and fixed-date events against them." },
  { title: "Who's coming?", deck: "The budget, the bookings and who owes whom are worked out for the whole group." },
  { title: "Make it yours.", deck: "" },
] as const;
const NEXT = ["Next", "Next", "Next", "Last: your account"];

/**
 * The welcome page for someone signed out: a sign-up in five questions, each asked at a stop on a globe in a
 * starfield. The first sits under the pitch and asks where they are based; the globe comes round to that city. Each
 * answer flies the route on to its next stop, west round the world, the camera riding the plane, and asks the next
 * question there: where the group wants to go, when and how many are going. At the end the camera pulls back, the
 * globe turns to show the whole loop, and the last stop makes the account (the card passed in as `children`). The
 * answers wait on this device; once they are in, Gadaboo makes the first trip from them and starts planning it (or,
 * with too little to plan from, the new-trip form opens with them filled in).
 */
export function Welcome({ children, signIn, guest }: { children: ReactNode; signIn?: ReactNode; /** A way in without an account, offered under the first question. */ guest?: ReactNode }) {
  usePageTitle("Plan the big trip together");
  const [draft, update] = useSignupDraft();
  const [step, setStep] = useState(0);
  const home = draft.home;
  const homeStop = useMemo<GlobeStop | null>(
    () => (home ? { code: home.airport.code, name: home.city.name, lat: home.city.lat, lon: home.city.lon } : null),
    [home],
  );
  const plan = useMemo(() => flightPlan(homeStop), [homeStop]);
  const g = useGlobeStage(plan, step);
  const panel = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLElement>(null);
  const moved = useRef(false);
  const go = (to: number) => {
    moved.current = true;
    setStep(Math.max(0, Math.min(SIGNUP_STEPS - 1, to)));
  };
  // A new question takes the cursor, except on a touch screen, where the keyboard would cover the flight.
  useEffect(() => {
    if (!moved.current) return;
    // On a phone the last question can leave the page scrolled down; bring the top of the globe back into view.
    const top = stage.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) window.scrollBy({ top, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    if (touchScreen()) panel.current?.focus({ preventScroll: true });
    else panel.current?.querySelector<HTMLElement>("input, button:not([data-back])")?.focus({ preventScroll: true });
  }, [step]);
  const summary = draftSummary(draft, shortDate);
  const stop = stepStop(step, plan);
  const last = plan.stops.at(-1)!;
  const q = QUESTIONS[step]!;
  const dateline = step === 0 ? (home ? home.city.name : "Anywhere") : step === SIGNUP_STEPS - 1 ? (plan.fromHome ? `Home, ${stop.name}` : stop.name) : stop.name;
  return (
    <main className="night pb-16">
      <section ref={stage} className="relative isolate flex min-h-svh flex-col bg-black text-[#a3a3a3]" aria-label="Gadaboo">
        <p className="sr-only">
          A globe draws a sample trip round the world{plan.fromHome ? `, starting and ending in ${plan.stops[0]!.name}` : ` from ${plan.stops[0]!.name} to ${last.name}`}, flying on a stop with each question.
        </p>
        {/* The globe: decorative; what it says is in the questions over it. */}
        <div ref={g.pin} className="absolute inset-0 -z-10 overflow-hidden bg-black" aria-hidden>
          <div className="globe-in absolute inset-0 opacity-[var(--globe-dim,1)]">
            <canvas ref={g.back} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.land} className="absolute inset-0 h-full w-full" />
            <canvas ref={g.front} className="absolute inset-0 h-full w-full" />
          </div>
          {/* Shade behind the questions, so they read over any part of the globe. */}
          <div className="absolute inset-0 bg-[linear-gradient(to_top,rgb(0_0_0/0.92)_0%,rgb(0_0_0/0.6)_45%,transparent_75%)] lg:bg-[linear-gradient(to_right,rgb(0_0_0/0.9)_0%,rgb(0_0_0/0.55)_38%,transparent_62%)]" />

          <div ref={g.hud} className="absolute inset-0 opacity-0">
            <div className="absolute right-4 top-14 w-[min(22rem,calc(100%-2rem))] text-right sm:right-6">
              <div className="text-[12px] font-semibold text-white">
                <span ref={g.legText} />
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[#a3a3a3] tabular-nums">
                <span ref={g.coordText} />
              </div>
              <span ref={g.bars} className="ml-auto mt-2.5 flex w-40 gap-1">
                {Array.from({ length: plan.legs }, (_, i) => (
                  <span key={i} className="h-px flex-1 bg-white/20 transition-colors data-[on]:bg-[#f7941d]" />
                ))}
              </span>
            </div>
            <div className="absolute bottom-5 right-4 hidden w-[22rem] lg:right-6 lg:block">
              <DeparturesBoard leg={g.leg} plan={plan} />
            </div>
            <div className="absolute bottom-5 right-[25rem] hidden text-right lg:block">
              <div className="text-xs">Distance travelled</div>
              <div className="title mt-0.5 text-3xl leading-none text-white tabular-nums">
                <span ref={g.kmText}>0</span>
                <span className="ml-1.5 font-sans text-xs text-[#a3a3a3]">/ {km(plan.totalKm)} km</span>
              </div>
              <div className="mt-1 text-xs">
                Stops reached <span ref={g.stopsText} className="font-semibold text-white tabular-nums" />
              </div>
            </div>
          </div>
        </div>

        {/* Someone coming back signs in from the top corner, without answering anything. */}
        {signIn ? (
          <p
            className="mx-auto w-full max-w-6xl px-4 pt-4 text-right text-sm text-[#e5e5e5] sm:px-6"
            data-testid="welcome-returning"
            onClickCapture={(e) => {
              // Without a sign-in service the link points at the account, which is the last stop.
              if ((e.target as HTMLElement).closest('a[href="#sign-in"]')) {
                e.preventDefault();
                go(SIGNUP_STEPS - 1);
              }
            }}
          >
            Been here before? {signIn}
          </p>
        ) : null}

        <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-end px-4 pb-10 pt-[38svh] sm:px-6 lg:justify-center lg:pt-10">
          <div ref={panel} key={step} tabIndex={-1} data-step-panel className="rise w-full max-w-md outline-none" aria-live="polite" data-testid={`signup-step-${step + 1}`}>
            {/* The dateline: where on the route this question is asked. */}
            <p className="text-[13px] font-semibold uppercase tracking-[0.08em] text-[#f7941d]" data-testid="welcome-dateline">
              {dateline} <span className="text-[#a3a3a3]">—</span>
            </p>
            {step === 0 ? (
              <>
                <h1 className="mt-3 text-[2.6rem] leading-[1.02] text-white sm:text-5xl">Plan the big trip with your whole group.</h1>
                <p className="mt-4 text-[16px] leading-relaxed text-[#d4d4d4]">
                  Tell Gadaboo where the group wants to go and when, and it drafts a route for everyone. Everyone votes on ideas, and it keeps an eye on visa days, fixed-date events, bookings and the budget.
                </p>
                {/* A whole trip in one tap, before any question: the sample's shared page, drawn on the server. A plain
                    link, so it works before the page's script has loaded; not prefetched, so it doesn't count a view
                    or compete with the first screen for the connection. */}
                <Link
                  href="/sample"
                  prefetch={false}
                  className={buttonClass({ variant: "board" }, "mt-5 h-11 gap-2 rounded-full border-white/25 bg-black/55 px-5 text-white backdrop-blur-md hover:border-white/60 hover:text-white")}
                  data-testid="welcome-sample"
                >
                  Look around a sample trip
                  <span aria-hidden>→</span>
                </Link>
                <hr className="my-6 border-white/15" />
              </>
            ) : null}
            {step < SIGNUP_STEPS - 1 ? (
              <form
                aria-labelledby="signup-question"
                data-testid={step === 0 ? "welcome-sign-up" : undefined}
                onSubmit={(e) => {
                  e.preventDefault();
                  go(step + 1);
                }}
              >
                {step === 0 ? (
                  <h2 id="signup-question" className="title text-2xl leading-tight text-white">
                    {q.title}
                  </h2>
                ) : (
                  <h1 id="signup-question" className="mt-3 text-[2.4rem] leading-[1.04] text-white sm:text-[2.8rem]">
                    {q.title}
                  </h1>
                )}
                <p className="mt-2 text-[15px] leading-relaxed text-[#a3a3a3]">{q.deck}</p>
                <div className="mt-5">
                  {step === 0 ? <AirportField id="signup-home" value={home} onChange={(h) => update({ home: h })} /> : null}
                  {step === 1 ? <PlacesField id="signup-places" value={draft.places} onChange={(places) => update({ places })} /> : null}
                  {step === 2 ? <WhenFields id="signup-when" startDate={draft.startDate} latestReturn={draft.latestReturn} onChange={update} /> : null}
                  {step === 3 ? <GroupField id="signup-group" value={draft.travellers} onChange={(travellers) => update({ travellers })} /> : null}
                </div>
                <div className="mt-7 flex items-center gap-5">
                  <Button type="submit" variant="primary" className="h-11 px-6">
                    {NEXT[step]}
                  </Button>
                  {step > 0 ? (
                    <button type="button" data-back className="text-sm text-[#d4d4d4] underline-offset-4 hover:underline" onClick={() => go(step - 1)}>
                      Back
                    </button>
                  ) : (
                    <span className="text-sm text-[#a3a3a3]">Free. No card needed.</span>
                  )}
                </div>
                {step === 0 && guest ? (
                  <div className="mt-6 max-w-[16rem] space-y-2" data-testid="welcome-guest">
                    <p className="text-sm text-[#a3a3a3]">Rather not answer anything yet?</p>
                    {guest}
                  </div>
                ) : null}
              </form>
            ) : (
              <div>
                <h1 className="mt-3 text-[2.4rem] leading-[1.04] text-white sm:text-[2.8rem]">{q.title}</h1>
                <p className="mt-3 text-[15px] leading-relaxed text-[#d4d4d4]">
                  {canAutoPlan(draft, localToday())
                    ? "Create your account and Gadaboo makes your first trip from this and starts drafting the route:"
                    : summary.length
                      ? "Create your account and your first trip opens with this filled in:"
                      : "Create your account and Gadaboo starts on your first trip. Routes, ideas, bookings and the budget stay together, and everyone sees the same plan."}
                </p>
                {summary.length ? (
                  <p className="mt-3 text-[15px] text-white" data-testid="signup-summary">
                    {summary.join(" · ")}
                  </p>
                ) : null}
                <div id="sign-in" className="mt-6" data-testid="welcome-sign-in">
                  {children}
                </div>
                <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
                  <button type="button" data-back className="text-[#d4d4d4] underline-offset-4 hover:underline" onClick={() => go(step - 1)}>
                    Back
                  </button>
                  <a href="#try-it" className="text-[#d4d4d4] underline-offset-4 hover:underline">
                    Try it first
                  </a>
                  <Link href="/guide" className="text-[#d4d4d4] underline-offset-4 hover:underline">
                    How Gadaboo works
                  </Link>
                </div>
              </div>
            )}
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
