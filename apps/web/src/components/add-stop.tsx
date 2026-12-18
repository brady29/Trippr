"use client";

import type { City, StopView } from "@gadaboo/contracts";
import {
  ARRIVE_MODES,
  bestInsertion,
  bookingNames,
  distanceKm,
  listNames,
  shortDate,
  suggestedNights,
  type ArriveMode,
  type InsertPlan,
  type NightsChange,
} from "@gadaboo/rules";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useCitySearch } from "@/lib/queries";
import { TownRows, useTownLookup } from "./town-lookup";
import { MODE_LABEL } from "./stop-card";
import { Button, Input, Select } from "./ui";
import { CityGuideBadge } from "./city-guide";

function useDebounced<T>(value: T, ms = 200) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const km = (n: number) => `${n.toLocaleString("en-CA")} km`;

/**
 * Add-stop search: pick a city, and Gadaboo suggests where it fits on the map
 * (the least backtracking) and how many nights, then shows what adding it
 * does to the dates and bookings before anything is saved.
 */
export function AddStop({
  stops,
  pending,
  plan,
  onAdd,
  latestReturn,
}: {
  stops: StopView[];
  /** The trip's home-by date: the preview warns when adding a stop goes past it. */
  latestReturn?: string | null;
  pending: boolean;
  /** What adding this city at this position does to the bookings (from the rules engine). */
  plan: (city: City, nights: number, position: number) => InsertPlan;
  /** `city` is the city as the search found it, so the new Stop can show before the server answers. */
  onAdd: (input: { cityCode: string; nights: number; arriveMode: ArriveMode; position: number }, trade: NightsChange[] | undefined, city: City) => void;
}) {
  const listId = useId();
  const [q, setQ] = useState("");
  const [city, setCity] = useState<City | null>(null);
  const [open, setOpen] = useState(false);
  const [nights, setNights] = useState(2);
  const [chosenMode, setMode] = useState<ArriveMode | null>(null);
  const [position, setPosition] = useState<number>(-1);
  const [choice, setChoice] = useState<number>(0);
  const search = useCitySearch(useDebounced(q.trim()));
  const towns = useTownLookup();
  // Keyboard: arrows move through the matches and Enter picks one, as in the trip quiz's city boxes.
  const [active, setActive] = useState(0);
  const matches = search.data ?? [];
  const box = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // The form sits at the foot of the page, where a list opening downwards falls off the screen: open it upwards
  // when there is more room above the box than below.
  const [dropUp, setDropUp] = useState(false);
  const openList = () => {
    const r = box.current?.getBoundingClientRect();
    if (r) setDropUp(window.innerHeight - r.bottom < 300 && r.top > window.innerHeight - r.bottom);
    setOpen(true);
  };
  const listShown = open && !city && (matches.length > 0 || q.trim().length >= 3);

  const fit = useMemo(() => (city ? bestInsertion(stops.map((s) => ({ lat: s.city.lat, lon: s.city.lon })), city) : null), [city, stops]);
  const at = position < 0 ? stops.length : position;
  // Until someone picks, the way in follows the distance from the stop before: a train for a short hop in the same country, a flight otherwise.
  const before = at > 0 ? stops[at - 1] : undefined;
  const mode: ArriveMode = chosenMode ?? (city && before && before.city.countryIso === city.countryIso && distanceKm(before.city, city) < 450 ? "train" : "flight");
  const preview = useMemo(() => (city ? plan(city, nights, at) : null), [city, nights, at, plan]);
  const name = (i: number) => stops[i]?.city.name;
  const where = (p: number) => (p === 0 ? (stops.length ? `before ${name(0)}` : "as the first stop") : p >= stops.length ? `after ${name(stops.length - 1)}, at the end` : `between ${name(p - 1)} and ${name(p)}`);

  const pick = (c: City) => {
    setCity(c);
    setOpen(false);
    const f = bestInsertion(stops.map((s) => ({ lat: s.city.lat, lon: s.city.lon })), c);
    setPosition(f.position >= stops.length ? -1 : f.position);
    setNights(suggestedNights(f));
    setChoice(0);
    // The preview (where it fits, what it does to the dates) opens under the box: bring it into view.
    setTimeout(() => form.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
  };

  const submit = () => {
    if (!city) return;
    const trade = preview?.impact.breaks.length ? preview.trades[choice]?.changes : undefined;
    onAdd({ cityCode: city.code, nights, arriveMode: mode, position: at }, trade, city);
    setCity(null);
    setQ("");
    setPosition(-1);
    setMode(null);
  };

  return (
    <form
      ref={form}
      className="scroll-mb-4 scroll-mt-4 space-y-2.5 rounded-2xl border border-dashed border-ink-faint/60 bg-card/60 p-3"
      aria-label="Add a stop"
      data-testid="add-stop"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.6fr)_6.75rem_minmax(0,1fr)_minmax(0,1fr)_auto]">
        <div className="relative">
          <Input
            ref={box}
            id="add-stop-search"
            role="combobox"
            aria-expanded={listShown}
            aria-controls={listShown ? listId : undefined}
            aria-activedescendant={listShown && matches.length ? `${listId}-${Math.min(active, matches.length - 1)}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            aria-label="Search for a city to add"
            placeholder="Add a stop: city name"
            value={city ? `${city.name} (${city.code})` : q}
            onChange={(e) => {
              setCity(null);
              setQ(e.target.value);
              setActive(0);
              openList();
              towns.reset();
            }}
            onKeyDown={(e) => {
              if (city) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                if (!matches.length) return;
                e.preventDefault();
                openList();
                setActive((i) => (e.key === "ArrowDown" ? Math.min(matches.length - 1, i + 1) : Math.max(0, i - 1)));
              } else if (e.key === "Enter" && listShown && matches.length) {
                // Enter picks the highlighted city; a second Enter (with a city picked) adds the stop.
                e.preventDefault();
                pick(matches[Math.min(active, matches.length - 1)]!);
              } else if (e.key === "Escape") setOpen(false);
            }}
            onFocus={openList}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
          />
          {listShown ? (
            <ul
              id={listId}
              role="listbox"
              className={`absolute z-20 max-h-80 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-lg ${dropUp ? "bottom-full mb-1" : "mt-1"}`}
            >
              {matches.map((c, i) => (
                <li key={c.code}>
                  <button
                    type="button"
                    role="option"
                    id={`${listId}-${i}`}
                    aria-selected={i === active}
                    tabIndex={-1}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper ${i === active ? "bg-paper" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(c)}
                  >
                    <span className="w-10 font-mono text-xs font-semibold">{c.code}</span>
                    <span className="flex-1">{c.name}</span>
                    <CityGuideBadge guide={c.guide} />
                    <span className="text-xs text-ink-faint">{c.countryName}</span>
                  </button>
                </li>
              ))}
              {q.trim().length >= 3 ? (
                <TownRows q={q.trim()} lookup={towns} onPick={pick} />
              ) : null}
            </ul>
          ) : null}
        </div>
        {/* A bare "2" said nothing: the word sits in the box with the number. */}
        <label className="relative block">
          <Input
            type="number"
            min={0}
            max={120}
            value={nights}
            onChange={(e) => setNights(Math.max(0, Number(e.target.value) || 0))}
            aria-label="Nights"
            className="pr-[3.4rem]"
          />
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-ink-soft" aria-hidden>
            night{nights === 1 ? "" : "s"}
          </span>
        </label>
        <Select value={mode} onChange={(e) => setMode(e.target.value as ArriveMode)} aria-label="Arrive by">
          {ARRIVE_MODES.map((m) => (
            <option key={m} value={m}>
              {MODE_LABEL[m]}
            </option>
          ))}
        </Select>
        <Select value={position} onChange={(e) => setPosition(Number(e.target.value))} aria-label="Position">
          <option value={-1}>At the end</option>
          {stops.map((s, i) => (
            <option key={s.id} value={i}>
              Before {s.city.name}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="primary" disabled={!city || pending}>
          Add stop
        </Button>
      </div>

      {city && fit && preview ? (
        <div className="space-y-2 rounded-xl bg-paper p-3 text-xs" data-testid="add-preview">
          <p className="text-ink">
            {fit.position === at ? (
              <>
                <span className="font-semibold">Fits best {where(at)}</span>
                {stops.length ? (
                  <span className="text-ink-soft">
                    {" "}
                    · {fit.addedKm < 25 ? "it's on the way, so it adds almost no travel" : `adds about ${km(fit.addedKm)} of travel`}
                    {fit.position < stops.length ? ` (at the end it would add ${km(fit.atEndKm)})` : ""}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <span className="font-semibold">Adding it {where(at)}.</span>{" "}
                <button type="button" className="font-medium text-sky hover:underline" onClick={() => setPosition(fit.position >= stops.length ? -1 : fit.position)}>
                  It fits best {where(fit.position)}
                </button>
              </>
            )}
          </p>
          {fit.nearest && fit.nearest.km < 80 ? (
            <p className="text-ink-soft">
              {city.name} is about {km(fit.nearest.km)} from {name(fit.nearest.index)}, so I&apos;d suggest 1 night. A day trip from there could work too.
            </p>
          ) : null}
          {preview.impact.breaks.length ? (
            <div className="space-y-1.5" role="radiogroup" aria-label="How to fit it in">
              <p className="font-medium text-err">
                {nights} night{nights === 1 ? "" : "s"} here would move {listNames(bookingNames(preview.impact.breaks))} off {bookingNames(preview.impact.breaks).length === 1 ? "its" : "their"} booked dates.
              </p>
              {preview.trades.map((t, i) => {
                const other = stops.find((s) => s.id === t.withStopId)!;
                return (
                  <label key={t.withStopId} className="flex cursor-pointer items-center gap-2" data-testid="add-trade">
                    <input type="radio" name="add-choice" checked={choice === i} onChange={() => setChoice(i)} className="accent-accent" />
                    Take {nights === 1 ? "the night" : `the ${nights} nights`} from {other.city.name} ({other.nights} → {other.nights - nights}). No bookings move.
                  </label>
                );
              })}
              <label className="flex cursor-pointer items-center gap-2 text-err">
                <input type="radio" name="add-choice" checked={choice === preview.trades.length} onChange={() => setChoice(preview.trades.length)} className="accent-accent" />
                Add it anyway and move the dates
              </label>
            </div>
          ) : (
            <p className="text-ink-soft" data-testid="add-impact">
              {preview.impact.homeBefore !== preview.impact.homeAfter ? `Home moves from ${shortDate(preview.impact.homeBefore)} to ${shortDate(preview.impact.homeAfter)}. ` : ""}
              {latestReturn && preview.impact.homeAfter > latestReturn && preview.impact.homeAfter !== preview.impact.homeBefore ? (
                <span className="font-medium text-warn" data-testid="add-stop-late">{`That's after your home-by date, ${shortDate(latestReturn)}: take nights from another stop or move home-by. `}</span>
              ) : null}
              No bookings move.
            </p>
          )}
        </div>
      ) : null}
    </form>
  );
}
