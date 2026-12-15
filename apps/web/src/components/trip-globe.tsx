"use client";

import type { Leg, RouteView, StopStay } from "@gadaboo/contracts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { angleBetween, clamp, easeInOutCubic, lerp, lonDelta, slerp, toLonLat, toVec, type Vec3 } from "@/lib/geo/globe";
import { modeName, tripPath, type PathPoint, type TripPath } from "@/lib/geo/trip-path";
import { ModeIcon, MinusIcon, PlusIcon, XIcon } from "./icons";
import { RouteGlobe, type GlobeStop } from "./route-globe";

/**
 * The route page's map, opened out into the welcome page's globe: the real trip flies itself leg by leg from home,
 * lighting each stop as it lands, then stays open to look round. Pick a stop (on the globe, in the rail, or with the
 * arrow keys) and the camera flies there and the card shows its dates, tickets, hotel and plans.
 */

type Cam = {
  lon: number;
  lat: number;
  roll: number;
  cx: number;
  cy: number;
  radius: number;
};

/** Where the globe sits: right of the card on a wide screen, above it on a phone. Radii are fractions of the shorter side. */
const FRAME = {
  wide: { cx: 0.62, cy: 0.5, roll: -6 },
  narrow: { cx: 0.5, cy: 0.3, roll: -6 },
};
const RIDE = 1.05;
const LOOK = 0.85;
/** Seconds the flight waits at each stop before the next leg. */
const DWELL = 0.9;

const km = (n: number) => `${Math.round(n).toLocaleString("en-CA")} km`;
const day = (iso: string | null | undefined) =>
  iso
    ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-CA", {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    : null;
const time = (iso: string | null | undefined) => (iso && iso.length >= 16 ? iso.slice(11, 16) : null);
const pad = (n: number) => String(n).padStart(2, "0");

const mixCam = (a: Cam, b: Cam, t: number): Cam => ({
  lon: a.lon + lonDelta(a.lon, b.lon) * t,
  lat: lerp(a.lat, b.lat, t),
  roll: lerp(a.roll, b.roll, t),
  cx: lerp(a.cx, b.cx, t),
  cy: lerp(a.cy, b.cy, t),
  radius: lerp(a.radius, b.radius, t),
});

/** The path as the globe renderer takes it: the repeated home at the end gets no dot of its own. */
const globeStops = (path: TripPath): GlobeStop[] =>
  path.points.map((p, i) => ({
    code: p.code,
    name: p.name,
    lon: p.lon,
    lat: p.lat,
    mode: path.modes[i],
    booked: path.booked[i],
    label: !(p.kind === "home" && p.at === "end"),
  }));

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

export default function TripGlobe({ view, onClose, onShowStop }: { view: RouteView; onClose: () => void; onShowStop: (stopId: string) => void }) {
  const path = useMemo(() => tripPath(view), [view]);
  const { points, legKm } = path;
  const last = points.length - 1;
  const canPlay = last > 0;
  const totalKm = legKm.reduce((a, b) => a + b, 0);
  const nights = view.stops.reduce((a, s) => a + s.nights, 0);

  const dialog = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const land = useRef<HTMLCanvasElement>(null);
  const front = useRef<HTMLCanvasElement>(null);
  const legText = useRef<HTMLSpanElement>(null);
  const kmText = useRef<HTMLSpanElement>(null);
  const rail = useRef<HTMLOListElement>(null);
  const globeRef = useRef<RouteGlobe | null>(null);
  const [sel, setSel] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** What the animation loop reads and the controls write. */
  const ctl = useRef({
    playing: false,
    sel: 0,
    pos: 0,
    dwell: 0,
    drawn: 0,
    zoom: 1,
    free: null as null | { lon: number; lat: number },
  });
  /** The trip as the animation loop sees it. A change to the route replaces it here; nothing restarts. */
  const data = useRef({ path, vecs: [] as Vec3[], totalKm });

  const select = (i: number) => {
    const k = clamp(i, 0, Math.max(0, last));
    Object.assign(ctl.current, { playing: false, sel: k, free: null });
    setPlaying(false);
    setSel(k);
  };
  const play = () => {
    if (!canPlay) return;
    const c = ctl.current;
    // From the stop picked, or from the start once the trip has been flown to the end.
    const from = c.sel >= last ? 0 : c.sel;
    Object.assign(c, { playing: true, pos: from, dwell: 0, drawn: from, free: null });
    setPlaying(true);
  };
  const pause = () => {
    const c = ctl.current;
    c.playing = false;
    c.sel = clamp(Math.floor(c.pos + 1e-6), 0, Math.max(0, last));
    setPlaying(false);
    setSel(c.sel);
  };
  const zoomBy = (f: number) => (ctl.current.zoom = clamp(ctl.current.zoom * f, 0.45, 3));

  // The route changed (or this is the first render): hand the new stops to the globe and keep the camera, the stop
  // picked and whether it's flying, trimmed to the new length.
  useEffect(() => {
    data.current = { path, vecs: path.points.map((p) => toVec(p.lon, p.lat)), totalKm: path.legKm.reduce((a, b) => a + b, 0) };
    globeRef.current?.setStops(globeStops(path));
    const c = ctl.current;
    const end = Math.max(0, path.points.length - 1);
    c.pos = Math.min(c.pos, end);
    c.drawn = Math.min(c.drawn, end);
    if (c.sel > end) {
      c.sel = end;
      setSel(end);
    }
    if (end === 0 && c.playing) {
      c.playing = false;
      setPlaying(false);
    }
  }, [path]);

  // Keep the picked stop's chip in view in the rail.
  useEffect(() => {
    rail.current?.querySelector<HTMLElement>(`[data-index="${sel}"]`)?.scrollIntoView?.({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [sel]);

  // The page behind stays put while the globe is open, and focus starts on the dialog itself, so space plays and
  // pauses rather than pressing whichever button would otherwise have it.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  // Keys: Esc closes, the arrows step through the stops, space plays and pauses, + and - zoom, and Tab stays inside.
  const keys = useRef({ onClose, select, play, pause, zoomBy });
  keys.current = { onClose, select, play, pause, zoomBy };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.key === "Tab") {
        const box = dialog.current;
        if (!box) return;
        const items = [...box.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
        const first = items[0];
        const end = items[items.length - 1];
        if (!first || !end) return;
        const active = document.activeElement;
        if (!box.contains(active) || active === box) (e.shiftKey ? end : first).focus();
        else if (e.shiftKey && active === first) end.focus();
        else if (!e.shiftKey && active === end) first.focus();
        else return;
        e.preventDefault();
        return;
      }
      const onControl = e.target instanceof HTMLElement && /^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(e.target.tagName);
      if (e.key === "Escape") k.onClose();
      else if (e.key === "ArrowRight") k.select(ctl.current.sel + 1);
      else if (e.key === "ArrowLeft") k.select(ctl.current.sel - 1);
      else if (e.key === " " && !onControl) (ctl.current.playing ? k.pause : k.play)();
      else if (e.key === "+" || e.key === "=") k.zoomBy(1.2);
      else if (e.key === "-") k.zoomBy(1 / 1.2);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The globe and its one animation loop, made once for as long as the dialog is open.
  useEffect(() => {
    const stage = front.current?.parentElement;
    if (!stage || !back.current || !land.current || !front.current) return;
    let globe: RouteGlobe;
    try {
      globe = new RouteGlobe(back.current, land.current, front.current, globeStops(data.current.path));
    } catch {
      return;
    }
    globeRef.current = globe;
    globe.loadLand();
    const end = () => Math.max(0, data.current.path.points.length - 1);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const wideQuery = window.matchMedia?.("(min-width: 1024px)");
    let size = { w: 1, h: 1 };
    const fit = () => {
      const r = stage.getBoundingClientRect();
      size = { w: r.width, h: r.height };
      globe.resize(r.width, r.height);
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(stage);

    // The flight starts by itself, a beat after opening, when there's somewhere to fly; with reduced motion the whole
    // trip is simply there.
    const c = ctl.current;
    if (reduced || end() === 0) Object.assign(c, { drawn: end(), pos: end() });
    else {
      Object.assign(c, { playing: true, pos: 0, dwell: -0.5, drawn: 0 });
      setPlaying(true);
    }

    // One finger turns the globe, two pinch to zoom, and a tap without a drag picks the stop under it.
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; zoom: number } | null = null;
    let drag: { x: number; y: number; lon: number; lat: number; moved: boolean } | null = null;
    let cam: Cam | null = null;
    const onDown = (e: PointerEvent) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      stage.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.max(1, dist(a!, b!)), zoom: c.zoom };
        drag = null;
        if (c.playing) keys.current.pause();
        return;
      }
      if (!cam || pointers.size > 2) return;
      drag = { x: e.clientX, y: e.clientY, lon: cam.lon, lat: cam.lat, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch) {
        const [a, b] = [...pointers.values()];
        if (a && b) c.zoom = clamp((pinch.zoom * dist(a, b)) / pinch.d, 0.45, 3);
        return;
      }
      if (!drag || !cam) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      if (!drag.moved) {
        drag.moved = true;
        if (c.playing) keys.current.pause();
      }
      // About a degree per degree of arc under the finger.
      const perPx = 57.3 / Math.max(80, cam.radius * Math.min(size.w, size.h));
      c.free = { lon: drag.lon - dx * perPx, lat: clamp(drag.lat + dy * perPx, -75, 75) };
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pinch) {
        if (pointers.size < 2) pinch = null;
        drag = null;
        return;
      }
      if (drag && !drag.moved) {
        const r = stage.getBoundingClientRect();
        const hit = globe.stopAt(e.clientX - r.left, e.clientY - r.top);
        if (hit >= 0) keys.current.select(hit);
      }
      drag = null;
    };
    // A touch the browser took back is never a tap.
    const onCancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      drag = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      c.zoom = clamp(c.zoom * Math.exp(-e.deltaY * 0.0015), 0.45, 3);
    };
    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onCancel);
    stage.addEventListener("wheel", onWheel, { passive: false });

    let lastT = performance.now();
    let shownSel = -1;
    const written = { leg: "", km: "" };
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - lastT) / 1000);
      lastT = now;
      if (document.hidden) return;
      const { path: route, vecs, totalKm: total } = data.current;
      const { points: pts, legKm: kms } = route;
      // A route with no stops and no home: nothing to draw until one is added.
      if (!pts.length) return;
      const lastIndex = pts.length - 1;
      const wide = wideQuery?.matches ?? true;
      const shot = FRAME[wide ? "wide" : "narrow"];

      let look: { lon: number; lat: number };
      let radius: number;
      if (c.playing && lastIndex > 0) {
        const k = Math.min(lastIndex - 1, Math.floor(c.pos + 1e-6));
        const span = Math.min(1, angleBetween(vecs[k]!, vecs[k + 1]!) / 0.9);
        if (c.pos - k < 1e-6 && c.dwell < DWELL) c.dwell += dt;
        else {
          c.pos = Math.min(k + 1, c.pos + dt / (1.3 + 2.4 * span));
          if (c.pos >= k + 1) c.dwell = 0;
        }
        const t = easeInOutCubic(clamp(c.pos - k));
        c.drawn = k + t;
        const rider = toLonLat(slerp(vecs[k]!, vecs[k + 1]!, t));
        look = { lon: rider.lon, lat: rider.lat - 5 };
        // Long hauls pull back mid-air, so both ends of an ocean crossing come into view.
        radius = RIDE * (1 - 0.55 * Math.sin(Math.PI * t) * span);
        c.sel = Math.min(lastIndex, Math.floor(c.pos + 1e-6));
        if (c.pos >= lastIndex) {
          c.playing = false;
          setPlaying(false);
        }
      } else {
        c.drawn = reduced ? lastIndex : c.drawn + (lastIndex - c.drawn) * (1 - Math.exp(-dt * 3));
        const p = pts[c.sel] ?? pts[0]!;
        look = c.free ?? { lon: p.lon, lat: p.lat - 4 };
        radius = LOOK;
      }
      if (c.sel !== shownSel) {
        shownSel = c.sel;
        setSel(c.sel);
      }
      const target: Cam = { ...shot, ...look, radius: radius * c.zoom };
      // Drags follow the finger; everything else glides.
      cam = !cam || reduced || (drag?.moved ?? false) ? target : mixCam(cam, target, 1 - Math.exp(-dt * 4.5));
      const lit = pts.map((_, i) => (i === 0 ? 1 : clamp((c.drawn - i + 0.25) * 4)));
      globe.draw({ ...cam, drawn: c.drawn, lit, ghost: 1, time: reduced ? 0 : now / 1000, focus: c.playing ? undefined : c.sel });

      // The readouts: the leg being flown or the stop picked, and the distance covered.
      const k = Math.min(Math.max(0, lastIndex - 1), Math.floor(c.drawn));
      const from = pts[k];
      const to = pts[k + 1];
      const legLine =
        c.playing && from && to
          ? `Leg ${pad(k + 1)}/${pad(lastIndex)} · ${from.code} → ${to.code} · ${modeName(route.modes[k + 1])}`
          : `${pad(c.sel + 1)}/${pad(pts.length)} · ${pts[c.sel]?.name ?? ""}`;
      // Flying, the distance so far; looking round, the distance to the stop picked.
      const flown = c.playing ? kms.slice(0, k).reduce((a, b) => a + b, 0) + (kms[k] ?? 0) * clamp(c.drawn - k) : kms.slice(0, c.sel).reduce((a, b) => a + b, 0);
      const kmLine = km(Math.min(total, flown));
      if (legText.current && written.leg !== legLine) legText.current.textContent = written.leg = legLine;
      if (kmText.current && written.km !== kmLine) kmText.current.textContent = written.km = kmLine;
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      sizes.disconnect();
      stage.removeEventListener("pointerdown", onDown);
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerup", onUp);
      stage.removeEventListener("pointercancel", onCancel);
      stage.removeEventListener("wheel", onWheel);
      globeRef.current = null;
      globe.dispose();
    };
  }, []);

  const point = points[sel] ?? points[0];
  const ctrl =
    "grid h-10 w-10 place-items-center rounded-full border border-white/15 bg-[#27355c]/90 text-white transition hover:bg-[#34446f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7941d] disabled:cursor-not-allowed disabled:opacity-40";
  const cardClass =
    "absolute inset-x-3 bottom-[5.25rem] max-h-[42svh] overflow-y-auto rounded-2xl bg-white text-[#1f2b4d] shadow-[0_18px_40px_-18px_rgb(0_0_0/0.7)] lg:inset-x-auto lg:bottom-auto lg:left-6 lg:top-32 lg:max-h-[calc(100svh-15rem)] lg:w-[24rem]";

  return createPortal(
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`3D globe of ${view.route.name}`}
      tabIndex={-1}
      className="fixed inset-0 z-[100] overflow-hidden bg-[#18223f] text-[#b4bdd4] outline-none"
      data-testid="trip-globe"
    >
      <div className="absolute inset-0 cursor-grab touch-none select-none active:cursor-grabbing">
        <canvas ref={back} className="absolute inset-0 h-full w-full" aria-hidden />
        <canvas ref={land} className="absolute inset-0 h-full w-full" aria-hidden />
        <canvas ref={front} className="absolute inset-0 h-full w-full" aria-hidden />
      </div>

      <header className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 bg-gradient-to-b from-[#18223f]/90 via-[#18223f]/50 to-transparent p-4 pb-10 sm:p-6 sm:pb-12">
        <div className="min-w-0">
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#b4bdd4]">
            <span className="mr-2 inline-block h-0.5 w-3 align-middle bg-[#f7941d]" />
            {view.trip.name} · 3D
          </p>
          <h2 className="mt-1 truncate text-2xl font-bold tracking-tight text-white sm:text-3xl">{view.route.name}</h2>
          <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.16em]">
            {view.stops.length} stops · {nights} nights · {km(totalKm)}
          </p>
        </div>
        <div className="pointer-events-auto flex shrink-0 gap-2">
          <button type="button" className={ctrl} onClick={() => zoomBy(1 / 1.25)} aria-label="Zoom out">
            <MinusIcon />
          </button>
          <button type="button" className={ctrl} onClick={() => zoomBy(1.25)} aria-label="Zoom in">
            <PlusIcon />
          </button>
          <button type="button" className={ctrl} onClick={onClose} aria-label="Close the 3D globe" data-testid="trip-globe-close">
            <XIcon />
          </button>
        </div>
      </header>

      {point ? (
        <aside className={cardClass} aria-live="polite" data-testid="trip-globe-card">
          <PointCard point={point} total={view.stops.length} next={points[sel + 1]} onShowStop={onShowStop} />
        </aside>
      ) : (
        <aside className={`${cardClass} px-5 py-4 text-sm`} data-testid="trip-globe-card">
          This route has no stops yet. Add one and it shows on the globe.
        </aside>
      )}

      <div className="pointer-events-none absolute bottom-24 right-6 hidden text-right font-mono uppercase lg:block">
        <span ref={legText} className="block text-xs font-semibold tracking-[0.14em] text-white" />
        <span className="mt-1 block text-[11px] tracking-[0.16em]">
          <span ref={kmText} className="text-2xl font-bold normal-case tracking-tight text-white" /> / {km(totalKm)}
        </span>
      </div>

      <nav className="absolute inset-x-0 bottom-0 flex items-center gap-2 border-t border-white/10 bg-[#18223f]/90 p-3 backdrop-blur" aria-label="Stops">
        <button
          type="button"
          className={`${ctrl} shrink-0 bg-[#f7941d] text-[#1f2b4d] hover:bg-[#ffa63d]`}
          onClick={playing ? pause : play}
          disabled={!canPlay}
          aria-label={playing ? "Pause the flight" : "Fly the trip"}
          data-testid="trip-globe-play"
        >
          {playing ? <PauseGlyph /> : <PlayGlyph />}
        </button>
        <ol ref={rail} className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-1 [scrollbar-width:none]">
          {points.map((p, i) => (
            <li key={`${p.code}-${i}`} data-index={i}>
              <button
                type="button"
                onClick={() => select(i)}
                aria-current={i === sel ? "step" : undefined}
                className={`flex flex-col items-start whitespace-nowrap rounded-lg border px-2.5 py-1 text-left font-mono transition ${
                  i === sel ? "border-[#f7941d] bg-[#f7941d]/15 text-white" : "border-white/10 text-[#b4bdd4] hover:border-white/30 hover:text-white"
                }`}
              >
                <span className="text-xs font-semibold tracking-[0.12em]">{p.code}</span>
                <span className="text-[10px] uppercase tracking-[0.1em] opacity-80">
                  {p.kind === "stop" ? day(p.stop.arrive) : p.at === "start" ? "Home" : "Home again"}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
    </div>,
    document.body,
  );
}

function PlayGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
      <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
    </svg>
  );
}
function PauseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
      <path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" fill="currentColor" />
    </svg>
  );
}

const LEG_STATUS: Record<string, { text: string; cls: string }> = {
  booked: { text: "Booked", cls: "bg-[#5cc28e]/20 text-[#1d7a4b]" },
  held: { text: "Held", cls: "bg-[#e9c46a]/30 text-[#8a6410]" },
  idea: { text: "Not booked", cls: "bg-[#1f2b4d]/8 text-[#5b6687]" },
};
const STAY_STATUS: Record<string, string> = {
  booked: "Booked",
  chosen: "Chosen",
  shortlist: "Shortlisted",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-dashed border-[#1f2b4d]/15 px-5 py-3.5">
      <h4 className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[#5b6687]">{title}</h4>
      {children}
    </section>
  );
}

function Legs({ legs, fallback }: { legs: Leg[]; fallback: ReactNode }) {
  if (!legs.length) return <p className="text-sm text-[#5b6687]">{fallback}</p>;
  return (
    <ul className="space-y-2">
      {legs.map((l) => {
        const status = LEG_STATUS[l.status] ?? LEG_STATUS.idea!;
        const when = [day(l.departAt), time(l.departAt)].filter(Boolean).join(" · ");
        return (
          <li key={l.id} className="flex items-start gap-2.5 text-sm">
            <ModeIcon mode={l.mode} className="mt-0.5 shrink-0 text-[#1f2b4d]" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">
                {l.from.code ?? l.from.name} → {l.to.code ?? l.to.name}
              </span>
              <span className="block text-xs text-[#5b6687]">
                {[l.operator, l.number].filter(Boolean).join(" ") || modeName(l.mode)}
                {when ? ` · ${when}` : ""}
                {l.priceCad != null ? ` · $${Math.round(l.priceCad).toLocaleString("en-CA")}` : ""}
              </span>
            </span>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] ${status.cls}`}>{status.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Stays({ stays }: { stays: StopStay[] }) {
  const order = { booked: 0, chosen: 1, shortlist: 2 } as Record<string, number>;
  const shown = [...stays].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3)).slice(0, 2);
  if (!shown.length) return <p className="text-sm text-[#5b6687]">No hotel picked yet.</p>;
  return (
    <ul className="space-y-1.5">
      {shown.map((s) => (
        <li key={s.hotel.id} className="flex items-baseline justify-between gap-3 text-sm">
          <span className="min-w-0 truncate font-semibold">{s.hotel.name}</span>
          <span className="shrink-0 text-xs text-[#5b6687]">
            {STAY_STATUS[s.status] ?? s.status}
            {s.perPersonCadPerNight != null ? ` · $${Math.round(s.perPersonCadPerNight)}/night` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The card for the picked point: a stop's dates, tickets in, hotel and plans; or home as the trip leaves and returns. */
function PointCard({ point, total, next, onShowStop }: { point: PathPoint; total: number; next?: PathPoint; onShowStop: (stopId: string) => void }) {
  if (point.kind === "home") {
    const leaving = point.at === "start";
    return (
      <>
        <div className="px-5 pb-4 pt-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#5b6687]">
            <span className="mr-2 inline-block h-0.5 w-3 align-middle bg-[#f7941d]" />
            {leaving ? "Setting off" : "Home again"}
          </p>
          <h3 className="mt-1.5 text-3xl font-bold tracking-tight">{point.name}</h3>
          <p className="mt-1 text-sm text-[#5b6687]">{point.date ? `${leaving ? "Leaving" : "Back"} ${day(point.date)}` : "Dates still open"}</p>
        </div>
        <Section title={leaving ? "First leg" : "Getting home"}>
          <Legs legs={leaving ? (next?.legs ?? []) : point.legs} fallback={leaving ? "No ticket out yet." : "No ticket home yet."} />
        </Section>
      </>
    );
  }
  const { stop } = point;
  const plans = stop.planned;
  return (
    <>
      <div className="px-5 pb-4 pt-5">
        <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.18em] text-[#5b6687]">
          <span>
            <span className="mr-2 inline-block h-0.5 w-3 align-middle bg-[#f7941d]" />
            Stop {pad(point.number)}/{pad(total)}
          </span>
          <span>{stop.country.name}</span>
        </div>
        <h3 className="mt-1.5 text-3xl font-bold tracking-tight">{stop.city.name}</h3>
        <p className="mt-1 text-sm text-[#5b6687]">
          {day(stop.arrive)} → {day(stop.depart)} · {stop.nights} {stop.nights === 1 ? "night" : "nights"}
        </p>
      </div>
      <Section title="Getting here">
        <Legs legs={stop.legs} fallback={`${modeName(stop.arriveMode)}, nothing picked yet.${stop.arriveNote ? ` ${stop.arriveNote}` : ""}`} />
      </Section>
      <Section title="Staying">
        <Stays stays={stop.stays} />
      </Section>
      <Section title={plans.length ? `Plans · ${plans.length}` : "Plans"}>
        {plans.length ? (
          <ul className="space-y-1 text-sm">
            {plans.slice(0, 4).map((a) => (
              <li key={a.id} className="truncate">
                {a.title}
              </li>
            ))}
            {plans.length > 4 ? <li className="text-xs text-[#5b6687]">and {plans.length - 4} more</li> : null}
          </ul>
        ) : (
          <p className="text-sm text-[#5b6687]">Nothing planned here yet.</p>
        )}
      </Section>
      <div className="border-t border-dashed border-[#1f2b4d]/15 px-5 py-3.5">
        <button
          type="button"
          onClick={() => onShowStop(stop.id)}
          className="w-full rounded-lg bg-[#1f2b4d] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#27355c]"
        >
          Show {stop.city.name} in the route
        </button>
      </div>
    </>
  );
}
