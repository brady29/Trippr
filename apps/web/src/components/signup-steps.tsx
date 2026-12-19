"use client";

import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  airportForTimeZone,
  airportLabel,
  cityOf,
  loadAirportBook,
  searchAirports,
  searchPlaces,
  type AirportBook,
  type AirportMatch,
  type HomeAirport,
  type HomePlace,
} from "@/lib/home-airports";
import { MAX_PLACES, MAX_TRAVELLERS, type DraftHome } from "@/lib/signup-draft";
import { XIcon } from "./icons";
import { Input, Label } from "./ui";

/*
 * The questions the welcome page asks on the way to an account, one to a step: where you are based, where the group
 * wants to go, when, and how many are going. Each is a plain field that reports its answer; the page keeps them
 * (lib/signup-draft), and once there is an account Gadaboo plans the first trip from them (or opens the new-trip
 * form with them filled in, when they are too few to plan from).
 */

export const SIGNUP_STEPS = 5;

/** "Step 2 of 5", with a pip for each step. */
export function StepLabel({ step, lead = "Sign up" }: { step: number; lead?: string }) {
  return (
    <div className="flex items-center gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-soft" data-testid={`step-label-${step}`}>
      <span className="whitespace-nowrap">
        {lead} · Step {step} of {SIGNUP_STEPS}
      </span>
      <span className="flex gap-1" aria-hidden>
        {Array.from({ length: SIGNUP_STEPS }, (_, i) => (
          <span key={i} className={`h-1 w-3 rounded-full sm:w-4 ${i < step ? "bg-accent" : "bg-white/15"}`} />
        ))}
      </span>
    </div>
  );
}

/**
 * The airport list, fetched a moment after the page settles so the box answers at once when it is used, and at once
 * when `now` is set (the box has the cursor). Null until it arrives; a failed fetch is tried again on the next use.
 */
export function useAirportBook(now: boolean): AirportBook | null {
  const [book, setBook] = useState<AirportBook | null>(null);
  useEffect(() => {
    if (book) return;
    let live = true;
    const load = () =>
      loadAirportBook().then(
        (b) => live && setBook(b),
        () => undefined,
      );
    if (now) {
      void load();
      return () => {
        live = false;
      };
    }
    const t = window.setTimeout(load, 1200);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [book, now]);
  return book;
}

type Option = { key: string; code: string; main: string; sub: string };

/** A text box with a list of answers under it. Arrow keys move, Enter picks the highlighted one, Escape closes. */
function Combo({
  id,
  label,
  placeholder,
  text,
  onText,
  options,
  onPick,
  note,
  hint,
}: {
  id: string;
  label: string;
  placeholder: string;
  /** What the box shows. */
  text: string;
  onText: (text: string) => void;
  options: Option[];
  onPick: (index: number) => void;
  /** Said under the box when there is text and nothing to offer. */
  note?: string | null;
  hint?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const shown = open && options.length > 0;
  const at = Math.min(active, options.length - 1);
  const pick = (i: number) => {
    onPick(i);
    setOpen(false);
    setActive(0);
  };
  return (
    <div className="relative">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown ? `${listId}-${at}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={text}
        placeholder={placeholder}
        className="h-11 text-[15px]"
        onChange={(e) => {
          onText(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!options.length) return;
            e.preventDefault();
            setOpen(true);
            setActive((i) => (e.key === "ArrowDown" ? Math.min(options.length - 1, i + 1) : Math.max(0, i - 1)));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (shown) pick(at);
          } else if (e.key === "Escape") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {hint}
      {open && note && !options.length ? <p className="absolute z-30 mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink-soft shadow-lg">{note}</p> : null}
      {shown ? (
        <ul role="listbox" id={listId} className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-[0_18px_40px_-12px_rgb(0_0_0/0.8)]">
          {options.map((o, i) => (
            <li key={o.key}>
              <button
                type="button"
                role="option"
                id={`${listId}-${i}`}
                aria-selected={i === at}
                tabIndex={-1}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper-2 ${i === at ? "bg-paper-2" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
              >
                <span className="w-9 shrink-0 font-mono text-xs font-semibold text-accent-text">{o.code}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{o.main}</span>
                  <span className="block truncate text-xs text-ink-faint">{o.sub}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const homeFrom = (airport: HomeAirport): DraftHome => ({ airport: { code: airport.code, name: airport.name }, city: cityOf(airport) });

/** The time zone the browser is set to, when it says. */
function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * "Based out of": type a city, a town or an airport and pick the airport you fly from. Until something is picked, it
 * offers the main airport of the browser's time zone as a one-tap guess.
 */
export function AirportField({ id, value, onChange }: { id: string; value: DraftHome | null; onChange: (home: DraftHome | null) => void }) {
  const [q, setQ] = useState("");
  const [touched, setTouched] = useState(false);
  const book = useAirportBook(touched);
  const matches: AirportMatch[] = book && !value ? searchAirports(book, q) : [];
  const [guess, setGuess] = useState<HomeAirport | null>(null);
  useEffect(() => {
    if (book) setGuess(airportForTimeZone(book, browserTimeZone()));
  }, [book]);
  const text = q.trim();
  return (
    <div onFocus={() => setTouched(true)}>
      <Combo
        id={id}
        label="Based out of"
        placeholder="Your city or airport: Toronto, YYZ…"
        text={value ? airportLabel(value.airport) : q}
        onText={(t) => {
          if (value) onChange(null);
          setQ(t);
        }}
        options={matches.map((m) => ({
          key: m.airport.code,
          code: m.airport.code,
          main: m.airport.name,
          sub: m.near ? `${m.near.km} km from ${m.near.name}, ${m.airport.city.countryName}` : `${m.airport.city.name}, ${m.airport.city.countryName}`,
        }))}
        onPick={(i) => {
          const m = matches[i];
          if (!m) return;
          onChange(homeFrom(m.airport));
          setQ("");
        }}
        note={text ? (book ? `No airport found for “${text}”. Try the nearest big city.` : "Finding airports…") : null}
      />
      {!value && !text && guess ? (
        <p className="mt-2 text-sm text-ink-soft" data-testid="airport-guess">
          Near {guess.city.name}?{" "}
          <button type="button" className="font-semibold text-accent-text underline-offset-2 hover:underline" onClick={() => onChange(homeFrom(guess))}>
            Use {airportLabel(guess)}
          </button>
        </p>
      ) : null}
    </div>
  );
}

const placeKey = (p: HomePlace) => (p.kind === "city" ? `c-${p.city.code}` : `n-${p.country.iso}`);
const placeName = (p: HomePlace) => (p.kind === "city" ? p.city.name : p.country.name);

/** Places people often start with, offered as one-tap answers before anything is typed. */
const POPULAR: HomePlace[] = [
  ["JP", "Japan"],
  ["IT", "Italy"],
  ["TH", "Thailand"],
  ["PT", "Portugal"],
  ["MX", "Mexico"],
  ["GR", "Greece"],
].map(([iso, name]) => ({ kind: "country", country: { iso: iso!, name: name!, cities: 0 } }));

/** "Where to?": cities and countries, as many as eight. A country lets Gadaboo choose the cities. */
export function PlacesField({ id, value, onChange }: { id: string; value: HomePlace[]; onChange: (places: HomePlace[]) => void }) {
  const [q, setQ] = useState("");
  const [touched, setTouched] = useState(false);
  const book = useAirportBook(touched);
  const taken = new Set(value.map(placeKey));
  const full = value.length >= MAX_PLACES;
  const matches = book && !full ? searchPlaces(book, q, 9).filter((p) => !taken.has(placeKey(p))).slice(0, 7) : [];
  const add = (p: HomePlace) => {
    if (!full && !taken.has(placeKey(p))) onChange([...value, p]);
  };
  const text = q.trim();
  const ideas = POPULAR.filter((p) => !taken.has(placeKey(p)));
  return (
    <div onFocus={() => setTouched(true)}>
      <Combo
        id={id}
        label="Places the group wants to go"
        placeholder={full ? "That's plenty to start with" : "A city or a country: Kyoto, Vietnam…"}
        text={q}
        onText={setQ}
        options={matches.map((p) => ({
          key: placeKey(p),
          code: p.kind === "city" ? p.city.code : p.country.iso,
          main: placeName(p),
          sub: p.kind === "city" ? p.city.countryName : "Country · Gadaboo picks the cities",
        }))}
        onPick={(i) => {
          const p = matches[i];
          if (!p) return;
          add(p);
          setQ("");
        }}
        note={text && !full ? (book ? `Nothing called “${text}” yet. You can add it once you're in.` : "Finding places…") : null}
      />
      {value.length ? (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Places picked">
          {value.map((p) => (
            <li key={placeKey(p)}>
              <button
                type="button"
                onClick={() => onChange(value.filter((x) => placeKey(x) !== placeKey(p)))}
                aria-label={`Remove ${placeName(p)}`}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-ink bg-ink pl-3 pr-2 text-sm font-medium text-paper transition-colors hover:bg-ink-soft"
              >
                {placeName(p)}
                <XIcon className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!full && ideas.length ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-faint">Popular:</span>
          {ideas.slice(0, 5).map((p) => (
            <button
              key={placeKey(p)}
              type="button"
              onClick={() => add(p)}
              className="inline-flex h-7 items-center rounded-full border border-line px-2.5 text-xs font-medium text-ink-soft transition-colors hover:border-ink-faint hover:text-ink"
            >
              {placeName(p)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const noChanges = () => () => {};

/**
 * Today where the person is, as the date boxes write it. Empty on the server and while the page hydrates (the
 * welcome is rendered on the server, whose day can differ), so the boxes get their lower bound just after.
 */
const useLocalToday = (): string => useSyncExternalStore(noChanges, () => new Date().toLocaleDateString("en-CA"), () => "");

/** "When?": the day the trip starts and the day everyone has to be home. Both can wait. */
export function WhenFields({ id, startDate, latestReturn, onChange }: { id: string; startDate: string; latestReturn: string; onChange: (dates: { startDate?: string; latestReturn?: string }) => void }) {
  const today = useLocalToday();
  const backwards = Boolean(startDate && latestReturn && latestReturn <= startDate);
  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor={`${id}-start`}>Leaving on</Label>
          <Input id={`${id}-start`} type="date" value={startDate} min={today || undefined} onChange={(e) => onChange({ startDate: e.target.value })} className="h-11 [color-scheme:dark]" />
        </div>
        <div>
          <Label htmlFor={`${id}-home`}>Home by</Label>
          <Input id={`${id}-home`} type="date" value={latestReturn} min={startDate || today || undefined} onChange={(e) => onChange({ latestReturn: e.target.value })} className="h-11 [color-scheme:dark]" />
        </div>
      </div>
      <p className={`mt-2 text-xs ${backwards ? "text-warn" : "text-ink-faint"}`} role={backwards ? "alert" : undefined}>
        {backwards ? "Home by has to be after the day you leave." : "A rough guess is fine, and you can leave either one empty: Gadaboo pencils in a start about two months out and suggests a length. You can change both on the trip."}
      </p>
    </div>
  );
}

/** "Who's coming?": how many people, counting you. */
export function GroupField({ id, value, onChange }: { id: string; value: number | null; onChange: (n: number) => void }) {
  const n = value ?? 2;
  const set = (next: number) => onChange(Math.max(1, Math.min(MAX_TRAVELLERS, next)));
  const round = "grid h-11 w-11 place-items-center rounded-lg border border-line text-xl font-semibold text-ink transition-colors hover:border-ink-faint disabled:opacity-40";
  return (
    <div>
      <Label htmlFor={id}>People going, counting you</Label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={round} onClick={() => set(n - 1)} disabled={n <= 1} aria-label="One fewer">
          −
        </button>
        <output id={id} className="w-14 text-center font-mono text-2xl font-semibold tabular-nums text-ink" aria-live="polite" data-testid="group-size">
          {n}
        </output>
        <button type="button" className={round} onClick={() => set(n + 1)} disabled={n >= MAX_TRAVELLERS} aria-label="One more">
          +
        </button>
        <span className="ml-1 flex flex-wrap gap-1.5">
          {[2, 4, 6, 8].map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={value === k}
              onClick={() => set(k)}
              className={`inline-flex h-8 items-center rounded-full border px-3 text-sm transition-colors ${value === k ? "border-ink bg-ink text-paper" : "border-line text-ink-soft hover:border-ink-faint hover:text-ink"}`}
            >
              {k}
            </button>
          ))}
        </span>
      </div>
      <p className="mt-2 text-xs text-ink-faint">Not sure who&apos;s in yet? Pick a guess. Everyone joins later with one invite link.</p>
    </div>
  );
}
