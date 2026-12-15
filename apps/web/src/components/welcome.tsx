"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { usePageTitle } from "@/lib/title";
import { NightMap, NightMapKey, type MapStop } from "./night-map";
import { Flaps } from "./shell";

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
    <div className="rounded-2xl bg-board p-4 text-amber-soft shadow-[var(--lift)]" data-testid="departures-board">
      <div className="mb-2.5 grid grid-cols-[4.6rem_minmax(0,1fr)_auto] gap-2 border-b border-board-3 pb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-soft">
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
              <span className="block truncate font-mono text-[10px] uppercase tracking-[0.14em] text-amber-soft">{r.via}</span>
            </span>
            <span className={`flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] ${i === 0 ? "text-accent" : "text-[#5cc28e]"}`}>
              <span className={`inline-block h-1.5 w-1.5 rounded-full ${i === 0 ? "blink bg-accent" : "bg-[#5cc28e]"}`} />
              {i === 0 ? "Boarding" : "On time"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Small drawings for the feature cards. */
/** A photo of an idea with up and down votes down its left side. */
function VoteArt() {
  return (
    <svg viewBox="0 0 64 48" className="h-12 w-16" aria-hidden>
      <rect x="14" y="5" width="40" height="38" rx="4" fill="var(--color-board)" />
      <circle cx="42" cy="16" r="5" fill="var(--color-mark)" />
      <path d="M24 37l8-9 6 6 5-5 8 8" fill="none" stroke="var(--color-ok)" strokeWidth="2" strokeLinejoin="round" />
      <rect x="6" y="11" width="13" height="26" rx="6.5" fill="var(--color-paper-2)" />
      <path d="M12.5 14 9 18.5h7z" fill="var(--color-accent)" />
      <rect x="10.5" y="22.5" width="4" height="3" rx="1" fill="var(--color-ink-faint)" />
      <path d="M12.5 34 9 29.5h7z" fill="none" stroke="var(--color-ink-faint)" strokeWidth="1.2" strokeLinejoin="round" />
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
  { title: "Vote on ideas", body: "I gather photos and clips of each place. Everyone votes them up or down, and the group's favourites rise to the top.", art: <VoteArt /> },
  { title: "Every route on one map", body: "Draft a few routes and compare them side by side. I check each one for visa days and fixed dates.", art: <RouteArt /> },
  { title: "Split the costs", body: "Keep track of bookings, the budget and who owes whom, in any currency.", art: <MoneyArt /> },
  { title: "Works with no signal", body: "Today's plan, your tickets and your hotels stay on your phone for when the train loses signal.", art: <OfflineArt /> },
];

/**
 * The welcome page for someone signed out, set like a boarding pass: the pitch and the sign-in pass on white card
 * stock, the sample route on a navy seat-back map beside it, the departures screen under that, and four cards that
 * say what Trippr does.
 */
export function Welcome({ children }: { children: ReactNode }) {
  usePageTitle("Plan the big trip together");
  return (
    <main className="pb-16">
      <section className="relative overflow-hidden" aria-label="Trippr">
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 pb-10 pt-8 sm:px-6 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:items-center lg:pb-16 lg:pt-12">
          <div className="rise space-y-5">
            <div className="hud-eyebrow font-mono text-[11px] uppercase tracking-[0.22em] text-ink-soft">Group trip planner</div>
            <h1 className="max-w-xl text-4xl font-bold leading-[1.04] tracking-tight sm:text-5xl lg:text-[3.5rem]">
              Plan the big trip with your{" "}
              <span className="relative whitespace-nowrap">
                whole group
                <svg viewBox="0 0 200 12" preserveAspectRatio="none" className="absolute -bottom-1.5 left-0 h-2.5 w-full text-accent" aria-hidden>
                  <path d="M2 9C50 3 140 2 198 7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                </svg>
              </span>
              .
            </h1>
            <p className="max-w-md text-[15px] leading-relaxed text-ink-soft">
              Tell me where you want to go and when, and I&apos;ll draft a route for the whole group. Everyone votes on ideas and compares routes while I keep an eye on visa days, fixed-date events, bookings and the budget.
            </p>
            {/* The sign-in pass straight after the pitch, at every width, so signing in is on the first screen. */}
            <div className="max-w-md" data-testid="welcome-sign-in">
              {children}
            </div>
          </div>
          <div className="rise space-y-4" style={{ animationDelay: "120ms" }}>
            <div className="relative overflow-hidden rounded-3xl bg-board shadow-[var(--lift)]">
              <div aria-hidden className="pointer-events-none absolute inset-x-4 top-3.5 z-10 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.18em] text-amber-soft">
                <span>Sample route</span>
                <span>Tokyo → Bali · 9 stops</span>
              </div>
              <NightMap stops={SAMPLE} className="h-[19rem] sm:h-[24rem] lg:h-[26rem]" label="A sample trip" insetTop={28} insetBottom={24}>
                <div className="pointer-events-none absolute bottom-3 right-4">
                  <NightMapKey modes={SAMPLE.slice(1).map((s) => s.mode ?? "flight")} />
                </div>
              </NightMap>
            </div>
            <DeparturesBoard />
          </div>
        </div>
      </section>

      <section className="mx-auto mt-6 max-w-6xl px-4 sm:px-6" aria-labelledby="welcome-features">
        <div className="hud-eyebrow font-mono text-[11px] uppercase tracking-[0.22em] text-ink-soft">What Trippr does</div>
        <h2 id="welcome-features" className="mt-2 max-w-2xl text-2xl font-bold tracking-tight sm:text-3xl">
          Every decision the group makes, in one plan.
        </h2>
        <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f, i) => (
            <div
              key={f.title}
              className="rise group rounded-2xl border border-line bg-card p-5 shadow-[var(--lift)] transition-[border-color,transform] duration-200 hover:-translate-y-0.5 hover:border-ink-faint"
              style={{ animationDelay: `${200 + i * 90}ms` }}
            >
              <div className="flex items-start justify-between">
                {f.art}
                <span className="font-mono text-xs font-semibold text-accent-text">{String(i + 1).padStart(2, "0")}</span>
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
        <span aria-hidden className="text-ink-faint">·</span>
        <Link href="/data" className="font-medium text-sky underline-offset-4 hover:underline">
          Where the places come from
        </Link>
      </footer>
    </main>
  );
}
