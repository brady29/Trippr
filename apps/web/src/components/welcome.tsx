"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { usePageTitle } from "@/lib/title";
import { NightMap, NightMapKey, type MapStop } from "./night-map";
import { Flaps } from "./shell";

/** Below this width the page is one column, and the sign-in card moves up under the pitch. */
const ONE_COLUMN = "(max-width: 1023px)";

function useOneColumn() {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(ONE_COLUMN).matches);
  useEffect(() => {
    const mq = window.matchMedia(ONE_COLUMN);
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return narrow;
}

/** A sample trip for the welcome scene: Japan, Korea, China, then south to Bali. */
const SAMPLE: MapStop[] = [
  { code: "TYO", name: "Tokyo", lat: 35.68, lon: 139.69 },
  { code: "UKY", name: "Kyoto", lat: 35.01, lon: 135.77, mode: "hsr" },
  { code: "SEL", name: "Seoul", lat: 37.57, lon: 126.98, mode: "flight" },
  { code: "BJS", name: "Beijing", lat: 39.9, lon: 116.4, mode: "flight" },
  { code: "SIA", name: "Xi'an", lat: 34.34, lon: 108.94, mode: "hsr" },
  { code: "HAN", name: "Hanoi", lat: 21.03, lon: 105.85, mode: "flight" },
  { code: "BKK", name: "Bangkok", lat: 13.76, lon: 100.5, mode: "flight" },
  { code: "SIN", name: "Singapore", lat: 1.35, lon: 103.82, mode: "train" },
  { code: "DPS", name: "Bali", lat: -8.65, lon: 115.22, mode: "flight" },
];

const DEPARTURES = [
  { time: "07:40", dest: "Kyoto", via: "Shinkansen" },
  { time: "09:15", dest: "Seoul", via: "Flight" },
  { time: "11:05", dest: "Xi'an", via: "High-speed rail" },
  { time: "13:30", dest: "Hanoi", via: "Flight" },
  { time: "15:50", dest: "Bangkok", via: "Flight" },
  { time: "18:20", dest: "Singapore", via: "Sleeper train" },
  { time: "21:45", dest: "Bali", via: "Flight" },
];

/** A departures board that moves along every few seconds, its rows turning like split flaps. */
function DeparturesBoard() {
  const [start, setStart] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = window.setInterval(() => setStart((s) => (s + 1) % DEPARTURES.length), 3600);
    return () => window.clearInterval(t);
  }, []);
  const rows = [0, 1, 2].map((i) => DEPARTURES[(start + i) % DEPARTURES.length]!);
  return (
    <div className="rounded-md border border-[rgb(122_247_255/0.18)] bg-black/55 p-3 shadow-[0_0_30px_-14px_rgb(46_230_255/0.6)] backdrop-blur-sm" data-testid="departures-board">
      <div className="mb-2 grid grid-cols-[4.6rem_minmax(0,1fr)_auto] gap-2 font-mono text-[9px] uppercase tracking-[0.2em] text-amber-soft/70">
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
              <span className="block truncate font-mono text-[9px] uppercase tracking-[0.16em] text-amber-soft/70">{r.via}</span>
            </span>
            <span className={`flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] ${i === 0 ? "neon text-[#ff4f86]" : "text-[#35f5a1]"}`}>
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${i === 0 ? "blink bg-[#ff2a6d]" : "bg-[#35f5a1]"}`} />
              {i === 0 ? "Boarding" : "On time"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Small drawings for the feature cards. */
function SwipeArt() {
  return (
    <svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden>
      <rect x="14" y="6" width="26" height="36" rx="4" fill="var(--color-paper-2)" transform="rotate(-10 27 24)" />
      <rect x="22" y="5" width="26" height="36" rx="4" fill="var(--color-board)" transform="rotate(8 35 23)" />
      <circle cx="36" cy="17" r="5" fill="var(--color-mark)" transform="rotate(8 35 23)" />
      <path d="M26 33l7-8 5 5 4-4 6 7" fill="none" stroke="var(--color-ok)" strokeWidth="2" strokeLinejoin="round" transform="rotate(8 35 23)" />
      <path d="M52 22h8m-3-3 3 3-3 3" fill="none" stroke="var(--color-ok)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
function RouteArt() {
  return (
    <svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden>
      <path d="M6 38 Q20 6 34 22 T60 10" fill="none" stroke="var(--color-sky)" strokeWidth="2" strokeDasharray="3 3" />
      <path d="M6 38 Q24 30 34 22" fill="none" stroke="var(--color-mark)" strokeWidth="3" strokeLinecap="round" />
      {[
        [6, 38],
        [34, 22],
        [60, 10],
      ].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="3.5" fill={i === 0 ? "var(--color-accent)" : "var(--color-ink)"} />
      ))}
    </svg>
  );
}
function MoneyArt() {
  return (
    <svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden>
      {[18, 30, 12, 24].map((h, i) => (
        <rect key={i} x={8 + i * 13} y={42 - h} width="9" height={h} rx="2" fill={i === 1 ? "var(--color-accent)" : "var(--color-ink-faint)"} />
      ))}
      <path d="M6 12h52" stroke="var(--color-mark)" strokeWidth="2" strokeDasharray="4 3" />
    </svg>
  );
}
function OfflineArt() {
  return (
    <svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden>
      <rect x="20" y="4" width="24" height="40" rx="5" fill="var(--color-board)" />
      <rect x="24" y="10" width="16" height="22" rx="2" fill="var(--color-board-3)" />
      <path d="M27 16h10M27 21h7M27 26h9" stroke="var(--color-amber-soft)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M48 14a10 10 0 0 1 0 14M52 10a16 16 0 0 1 0 22" fill="none" stroke="var(--color-ink-faint)" strokeWidth="2" strokeLinecap="round" />
      <path d="M46 8l12 26" stroke="var(--color-accent)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

const FEATURES = [
  { title: "Swipe on ideas", body: "Photos and clips of every place. Everyone swipes, and the favourites rise to the top.", art: <SwipeArt /> },
  { title: "Compare routes on one map", body: "Draft a few routes, put them side by side, and see visa days and fixed dates checked.", art: <RouteArt /> },
  { title: "Split the costs", body: "Bookings, budgets and who owes whom, in any currency.", art: <MoneyArt /> },
  { title: "Plans with no signal", body: "Today's plan, tickets and hotels stay on the phone for the train.", art: <OfflineArt /> },
];

/** Four neon corner brackets round a frame, drawn over it. */
function HudCorners({ className = "" }: { className?: string }) {
  const corner = "absolute h-4 w-4 border-[rgb(122_247_255/0.7)]";
  return (
    <span className={`pointer-events-none absolute inset-0 ${className}`} aria-hidden>
      <span className={`${corner} left-0 top-0 border-l border-t`} />
      <span className={`${corner} right-0 top-0 border-r border-t`} />
      <span className={`${corner} bottom-0 left-0 border-b border-l`} />
      <span className={`${corner} bottom-0 right-0 border-b border-r`} />
    </span>
  );
}

/**
 * The welcome page for someone signed out: a night-city terminal. The route lights up on a neon map, the
 * departures board turns, the sign-in pass sits under the pitch, and four panels say what Trippr does.
 */
export function Welcome({ children }: { children: ReactNode }) {
  usePageTitle("Plan the big trip together");
  // One sign-in card, in one of two places: on a phone it comes straight after the pitch, so signing in is on the
  // first screen instead of under the map and the board; on a laptop it sits over the bottom edge of the scene.
  const narrow = useOneColumn();
  return (
    <main className="pb-16">
      <section className="hud-board relative overflow-hidden bg-board text-amber-soft" aria-label="Trippr">
        {/* The city far below: a perspective grid running to a rose horizon. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[55%] opacity-60 [mask-image:linear-gradient(to_top,#000,transparent)]" aria-hidden>
          <div className="absolute inset-0 origin-bottom [transform:perspective(420px)_rotateX(62deg)] bg-[linear-gradient(rgb(255_42_109/0.35)_1px,transparent_1px),linear-gradient(90deg,rgb(46_230_255/0.28)_1px,transparent_1px)] bg-[size:56px_56px]" />
        </div>
        <div className="pointer-events-none absolute inset-0 opacity-70" aria-hidden>
          {Array.from({ length: 28 }, (_, i) => (
            <span
              key={i}
              className="twinkle absolute h-px w-px rounded-full bg-[#7af7ff]"
              style={{ left: `${(i * 37) % 100}%`, top: `${(i * 53) % 45}%`, animationDelay: `${(i % 7) * 0.45}s`, opacity: 0.5 + (i % 3) * 0.2 }}
            />
          ))}
        </div>
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 pt-10 sm:px-6 lg:min-h-[calc(100dvh-3.25rem)] lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:items-center lg:pb-20 lg:pt-12">
          <div className="rise space-y-6">
            <div className="hud-eyebrow flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.28em] text-amber-soft">
              Group trip planner
              <span className="blink ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[#ff2a6d]" aria-hidden />
            </div>
            <div className="text-2xl sm:text-3xl">
              <Flaps text="Trippr" />
            </div>
            <h1 className="glitch-in max-w-xl font-display text-4xl font-bold leading-[1.02] tracking-tight text-white sm:text-5xl lg:text-6xl">
              Plan the big trip with your <span className="neon text-[#7af7ff]">whole group</span>.
            </h1>
            <p className="max-w-md text-base leading-relaxed text-[#c3d0e6]">
              Draft routes across countries, swipe on places together, and keep bookings and costs in one shared plan.
            </p>
            <p className="flex max-w-md flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs uppercase tracking-[0.14em] text-[#35f5a1]">
              <span>Visa days and fixed dates checked on every route</span>
            </p>
            {narrow ? (
              <div className="max-w-md" data-testid="welcome-sign-in">
                {children}
              </div>
            ) : null}
            <div className="hidden lg:block">
              <DeparturesBoard />
            </div>
          </div>
          <div className="relative -mx-4 sm:-mx-6 lg:mx-0">
            <div className="relative lg:p-3">
              <HudCorners className="hidden lg:block" />
              <div className="pointer-events-none absolute left-4 top-4 z-10 hidden font-mono text-[10px] uppercase tracking-[0.22em] text-[#7af7ff]/80 lg:block">
                Route // Tokyo → Bali · 9 stops
              </div>
              <NightMap stops={SAMPLE} className="nm-fade h-[19rem] sm:h-[24rem] lg:h-[34rem]" label="A sample trip">
                <div className="pointer-events-none absolute bottom-3 left-4">
                  <NightMapKey modes={SAMPLE.slice(1).map((s) => s.mode ?? "flight")} />
                </div>
              </NightMap>
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-board to-transparent lg:hidden" />
          </div>
        </div>
        <div className="relative mx-auto max-w-6xl px-4 pb-8 sm:px-6 lg:hidden">
          <DeparturesBoard />
        </div>
      </section>

      {narrow ? null : (
        <div className="relative z-10 mx-auto -mt-14 max-w-md px-4" data-testid="welcome-sign-in">
          {children}
        </div>
      )}

      <section className="mx-auto mt-16 max-w-6xl px-4 sm:px-6" aria-labelledby="welcome-features">
        <div className="hud-eyebrow font-mono text-[11px] uppercase tracking-[0.28em] text-ink-soft">What Trippr does</div>
        <h2 id="welcome-features" className="mt-2 max-w-2xl font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Every decision the group makes, in one plan.
        </h2>
        <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f, i) => (
            <div
              key={f.title}
              className="rise group rounded-2xl border border-line bg-card p-5 transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-glow/60 hover:shadow-[0_18px_40px_-24px_var(--color-glow)]"
              style={{ animationDelay: `${200 + i * 90}ms` }}
            >
              <div className="flex items-start justify-between">
                {f.art}
                <span className="font-display text-sm font-bold text-sky">{String(i + 1).padStart(2, "0")}</span>
              </div>
              <h3 className="mt-3 text-lg font-semibold">{f.title}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-ink-soft">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="mx-auto mt-12 flex max-w-6xl flex-wrap items-center justify-center gap-x-5 gap-y-2 border-t border-line px-4 pt-6 text-sm text-ink-soft sm:px-6">
        <Link href="/guide" className="font-medium text-sky underline-offset-4 hover:underline">
          How Trippr works
        </Link>
        <span aria-hidden className="text-glow-2">//</span>
        <Link href="/data" className="font-medium text-sky underline-offset-4 hover:underline">
          Where the places come from
        </Link>
      </footer>
    </main>
  );
}
