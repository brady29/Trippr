"use client";

import type { StopView, TravelOptionsResult } from "@gadaboo/contracts";
import { TRAVEL_LABEL, formatDuration, travelLinks, type LegOption, type TravelPriority } from "@gadaboo/rules";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { BookingLinks } from "./booking-links";
import { BusIcon, ModeIcon } from "./icons";
import { keys } from "@/lib/query-keys";

/** The fields the booking-link builders need from a stop. */
export const linkCity = (s: StopView) => ({ code: s.city.code, name: s.city.name, countryIso: s.city.countryIso });

const PRIORITIES: { id: TravelPriority; label: string }[] = [
  { id: "balanced", label: "Best overall" },
  { id: "fastest", label: "Fastest" },
  { id: "cheapest", label: "Cheapest" },
];

function OptionIcon({ option }: { option: LegOption }) {
  if (option.mode === "car") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-ink-soft">
        <path d="M5 17h14M6 17v2M18 17v2M3 13l2-5a2 2 0 0 1 2-1h10a2 2 0 0 1 2 1l2 5v4H3z" />
        <circle cx="7.5" cy="13.5" r="1" />
        <circle cx="16.5" cy="13.5" r="1" />
      </svg>
    );
  }
  if (option.mode === "bus") return <BusIcon className="text-ink-soft" />;
  return <ModeIcon mode={option.mode === "hsr" ? "train" : option.mode} className={option.mode === "flight" ? "text-sky" : "text-rail"} />;
}

/** What a price rests on, as a badge. */
const PRICED: Record<LegOption["cost"]["source"], { label: string; tone: string }> = {
  booked: { label: "booked", tone: "bg-ok/15 text-ok" },
  entered: { label: "entered", tone: "bg-ok/15 text-ok" },
  fare: { label: "live fare", tone: "bg-sky/15 text-sky" },
  link: { label: "researched", tone: "bg-sky/15 text-sky" },
  formula: { label: "estimate", tone: "bg-paper-2 text-ink-faint" },
  distance: { label: "estimate", tone: "bg-paper-2 text-ink-faint" },
};

/** Where a journey leaves from: the stop before, or home. */
interface Origin {
  code: string;
  name: string;
  countryIso: string;
}

/**
 * "Best way here": compares flying, rail, bus and a car from the previous
 * stop (or from home, for the first stop), with door-to-door time and an
 * estimated cost (flights in the trip's cabin), and lets an editor apply one
 * to the stop. With `ownCar` the car is the group's own, costing fuel and
 * tolls rather than a rental.
 */
export function TravelOptions({
  stop,
  prev,
  home,
  ownCar = false,
  travellers,
  cabin,
  canEdit,
  onUse,
}: {
  stop: StopView;
  prev?: StopView;
  /** Home, for the first stop: where the group leaves from when there is no stop before. */
  home?: Origin | null;
  ownCar?: boolean;
  travellers: number;
  /** The trip's flight comfort level: 1 economy to 4 first. */
  cabin: number;
  canEdit: boolean;
  onUse: (option: LegOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [priority, setPriority] = useState<TravelPriority>("balanced");
  const ready = useAuth().status === "signedIn";
  const origin: Origin | null = prev ? linkCity(prev) : (home ?? null);
  const from = origin?.code;
  // Leave the day before the stop starts, or on its first day from home.
  const date = prev ? prev.depart : stop.arrive;
  const query = useQuery({
    queryKey: keys.travelOptions(from, stop.city.code, travellers, priority, cabin, date, ownCar),
    queryFn: () =>
      api<TravelOptionsResult>(
        `/travel-options?from=${from}&to=${stop.city.code}&travellers=${travellers}&priority=${priority}&cabin=${cabin}${date ? `&date=${date}` : ""}${ownCar ? "&ownCar=true" : ""}`,
      ),
    enabled: ready && open && Boolean(from) && from !== stop.city.code,
    staleTime: 10 * 60_000,
  });
  if (!origin || origin.code === stop.city.code) return null;

  return (
    <div className="text-xs" data-testid="travel-options">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-1 font-medium text-sky hover:underline"
      >
        {open ? "Hide" : "Best way here"} from {origin.name}
      </button>
      {open ? (
        <div className="mt-2 space-y-2 rounded-xl border border-line bg-paper p-2.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Rank by">
            {PRIORITIES.map((p) => (
              <button
                key={p.id}
                aria-pressed={priority === p.id}
                onClick={() => setPriority(p.id)}
                className={`rounded-md border px-2 py-0.5 ${priority === p.id ? "border-board bg-board text-amber" : "border-line bg-card hover:border-ink-faint"}`}
              >
                {p.label}
              </button>
            ))}
            {query.data ? <span className="ml-auto text-ink-faint">{query.data.distanceKm.toLocaleString()} km · {travellers} traveller{travellers === 1 ? "" : "s"}</span> : null}
          </div>
          {query.isPending ? <p className="text-ink-faint">Working out the options…</p> : null}
          {query.error ? <p className="text-err">{query.error instanceof Error ? query.error.message : "I couldn't load the options. Try again in a moment."}</p> : null}
          <ul className="space-y-1.5">
            {query.data?.options.map((o) => (
              <li
                key={o.mode}
                className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 ${o.recommended ? "border border-ok/40 bg-ok/10" : "bg-card"}`}
              >
                <OptionIcon option={o} />
                <span className="font-medium">{o.mode === "car" && ownCar ? "Your car" : TRAVEL_LABEL[o.mode]}</span>
                {o.recommended ? <span className="rounded-full bg-ok px-1.5 py-px text-xs font-semibold text-on-ok">Recommended</span> : null}
                <span className="font-mono">{formatDuration(o.minutes)}</span>
                <span className="font-mono">${o.perPersonCad} pp</span>
                {o.mode === "car" ? <span className="text-ink-faint">(${o.groupCad} for the group)</span> : null}
                <span className={`rounded px-1 text-xs ${PRICED[o.cost.source].tone}`}>{PRICED[o.cost.source].label}</span>
                {canEdit ? (
                  <button onClick={() => onUse(o)} className="ml-auto font-medium text-sky hover:underline" aria-label={`Use ${TRAVEL_LABEL[o.mode]} to reach ${stop.city.name}`}>
                    Use
                  </button>
                ) : null}
                <p className="w-full text-[11px] text-ink-soft">{o.note}</p>
                <BookingLinks
                  className="w-full"
                  label="Find tickets on"
                  // The group's own car needs no booking; the home city's country comes from the API when the page lacks it.
                  links={o.mode === "car" && ownCar ? [] : travelLinks(o.mode, { ...origin, countryIso: origin.countryIso || (query.data?.from.countryIso ?? "") }, linkCity(stop), date, travellers)}
                />
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ink-faint">
            Door-to-door times and rough per-person costs in CAD. &ldquo;Researched&rdquo; options come from stored travel links and &ldquo;live fare&rdquo; from a recent fare search; I estimate the others from distance.
          </p>
        </div>
      ) : null}
    </div>
  );
}
