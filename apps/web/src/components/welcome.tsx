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
    <div className="rounded-xl border border-white/10 bg-black/40 p-3 backdrop-blur-sm" data-testid="departures-board">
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
            <span className={`flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.14em] ${i === 0 ? "text-[#ff5a4d]" : "text-[#4cc38a]"}`}>
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${i === 0 ? "blink bg-[#ff5a4d]" : "bg-[#4cc38a]"}`} />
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
      <circle cx="36" cy="17" r="5" fill="#f2c94c" transform="rotate(8 35 23)" />
      <path d="M26 33l7-8 5 5 4-4 6 7" fill="none" stroke="#4cc38a" strokeWidth="2" strokeLinejoin="round" transform="rotate(8 35 23)" />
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
  { title: "Swipe on ideas", body: "I gather photos and clips of each place. Everyone swipes, and the group's favourites rise to the top.", art: <SwipeArt /> },
  { title: "Every route on one map", body: "Draft a few routes and compare them side by side. I check each one for visa days and fixed dates.", art: <RouteArt /> },
  { title: "Split the costs", body: "Keep track of bookings, the budget and who owes whom, in any currency.", art: <MoneyArt /> },
  { title: "Works with no signal", body: "Today's plan, your tickets and your hotels stay on your phone for when the train loses signal.", art: <OfflineArt /> },
];

/**
 * The welcome page for someone signed out: the route seen from a night
 * flight, a departures board, the sign-in card, and what Trippr does.
 */
export function Welcome({ children }: { children: ReactNode }) {
  usePageTitle("Plan the big trip together");
  // One sign-in card, in one of two places: on a phone it comes straight after the pitch, so signing in is on the
  // first screen instead of under the map and the board; on a laptop it sits over the bottom edge of the scene.
  const narrow = useOneColumn();
  return (
    <main className="pb-12">
      <section className="relative overflow-hidden bg-board text-amber-soft" aria-label="Trippr">
        <div className="pointer-events-none absolute inset-0 opacity-70" aria-hidden>
          {Array.from({ length: 28 }, (_, i) => (
            <span
              key={i}
              className="twinkle absolute h-px w-px rounded-full bg-white"
              style={{ left: `${(i * 37) % 100}%`, top: `${(i * 53) % 45}%`, animationDelay: `${(i % 7) * 0.45}s`, opacity: 0.5 + (i % 3) * 0.2 }}
            />
          ))}
        </div>
        <div className="relative mx-auto grid max-w-6xl gap-6 px-4 pt-8 sm:px-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center lg:py-10">
          <div className="rise space-y-5">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.28em] text-amber-soft/70">
              <span className="blink inline-block h-1.5 w-1.5 rounded-full bg-[#ff5a4d]" />
              Now boarding
            </div>
            <h1 className="text-3xl sm:text-4xl">
              <Flaps text="Trippr" />
            </h1>
            <p className="max-w-md text-2xl font-semibold leading-tight text-white sm:text-3xl">
              Plan the big trip <span className="text-[#f2c94c]">together</span>.
            </p>
            <p className="max-w-md text-sm leading-relaxed text-amber-soft/80">
              Tell me where you want to go and when, and I&apos;ll draft a route for the whole group. Everyone swipes on ideas and compares routes while I keep an eye on visa days, fixed-date events, bookings and the budget.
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
            <NightMap stops={SAMPLE} className="nm-fade h-[19rem] sm:h-[24rem] lg:h-[32rem]" label="A sample trip">
              <div className="pointer-events-none absolute bottom-3 left-4">
                <NightMapKey modes={SAMPLE.slice(1).map((s) => s.mode ?? "flight")} />
              </div>
            </NightMap>
            <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-board to-transparent lg:hidden" />
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-8 sm:px-6 lg:hidden">
          <DeparturesBoard />
        </div>
      </section>

      {narrow ? null : (
        <div className="relative z-10 mx-auto -mt-10 max-w-md px-4" data-testid="welcome-sign-in">
          {children}
        </div>
      )}

      <section className="mx-auto mt-10 grid max-w-6xl gap-3 px-4 sm:grid-cols-2 sm:px-6 lg:grid-cols-4" aria-label="What Trippr does">
        {FEATURES.map((f, i) => (
          <div key={f.title} className="rise rounded-2xl border border-line bg-card p-4 shadow-[0_10px_30px_-22px_rgb(0_0_0/0.45)]" style={{ animationDelay: `${200 + i * 90}ms` }}>
            {f.art}
            <h2 className="mt-2 font-semibold">{f.title}</h2>
            <p className="mt-1 text-sm text-ink-soft">{f.body}</p>
          </div>
        ))}
      </section>

      <footer className="mx-auto mt-8 flex max-w-6xl flex-wrap items-center justify-center gap-x-5 gap-y-2 px-4 text-sm text-ink-soft sm:px-6">
        <Link href="/guide" className="font-medium text-sky hover:underline">
          How Trippr works
        </Link>
        <span aria-hidden>·</span>
        <Link href="/data" className="font-medium text-sky hover:underline">
          Where the places come from
        </Link>
      </footer>
    </main>
  );
}
