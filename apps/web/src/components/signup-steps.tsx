"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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


/*
 * The questions the welcome page asks on the way to an account, one to a step: where you are based, where the group
 * wants to go, when, and how many are going. Each is a plain field that reports its answer; the page keeps them
 * (lib/signup-draft), and once there is an account Gadaboo plans the first trip from them (or opens the new-trip
 * form with them filled in, when they are too few to plan from).
 */

export const SIGNUP_STEPS = 5;

/** A field's name over it: small, in the text face. */
function FieldLabel({ htmlFor, children }: { htmlFor?: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block text-[13px] text-[#a3a3a3]">
      {children}
    </label>
  );
}
/** A text box drawn as a single rule, the way a form is set in print. */
const LINE =
  "line-field h-12 w-full min-w-0 border-0 border-b border-white/25 bg-transparent px-0 text-base text-white placeholder:text-[#737373] focus:border-white focus:shadow-[0_1px_0_0_white] focus:outline-none focus-visible:outline-none";

/** The tail an answer adds to what has been typed, when it starts with it: "Tor" and "Toronto Pearson" give "onto Pearson". */
export function completionOf(typed: string, answer: string | undefined): string {
  if (!typed || !answer) return "";
  return answer.toLowerCase().startsWith(typed.toLowerCase()) ? answer.slice(typed.length) : "";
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
  // Autofill: the first answer finishes what is typed, greyed after the cursor; Tab, the right arrow or Enter takes it.
  const tail = open ? completionOf(text, options[0]?.main) : "";
  const pick = (i: number) => {
    onPick(i);
    setOpen(false);
    setActive(0);
  };
  return (
    <div className="relative">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="relative">
      {tail ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre text-base" data-testid="autofill">
          <span className="invisible">{text}</span>
          <span className="text-[#737373]">{tail}</span>
        </span>
      ) : null}
      <input
        id={id}
        role="combobox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown ? `${listId}-${at}` : undefined}
        aria-autocomplete="both"
        autoComplete="off"
        value={text}
        placeholder={placeholder}
        className={`relative ${LINE}`}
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
            // With nothing to pick, Enter moves on to the next question.
            if (!shown) return;
            e.preventDefault();
            pick(at);
          } else if ((e.key === "Tab" || e.key === "ArrowRight") && tail && e.currentTarget.selectionStart === text.length) {
            e.preventDefault();
            pick(0);
          } else if (e.key === "Escape") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      </div>
      {hint}
      {open && note && !options.length ? <p className="mt-2 text-sm text-[#a3a3a3]">{note}</p> : null}
      {shown ? (
        <ul role="listbox" id={listId} className="absolute z-30 max-h-72 w-full overflow-auto border-x border-b border-white/15 bg-black">
          {options.map((o, i) => (
            <li key={o.key}>
              <button
                type="button"
                role="option"
                id={`${listId}-${i}`}
                aria-selected={i === at}
                tabIndex={-1}
                className={`flex w-full items-baseline gap-3 px-3 py-2.5 text-left text-[15px] hover:bg-white/10 ${i === at ? "bg-white/10" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
              >
                <span className="w-9 shrink-0 text-xs font-semibold text-[#a3a3a3]">{o.code}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-white">{o.main}</span>
                  <span className="block truncate text-[13px] text-[#a3a3a3]">{o.sub}</span>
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
  // Autofill: with nothing answered, the main airport of the browser's time zone fills the box once. Clearing it
  // leaves it clear, with the guess offered under it.
  const filled = useRef(false);
  useEffect(() => {
    if (!guess || filled.current) return;
    filled.current = true;
    if (!value && !q) onChange(homeFrom(guess));
  }, [guess, value, q, onChange]);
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
        <p className="mt-2 text-sm text-[#a3a3a3]" data-testid="airport-guess">
          Near {guess.city.name}?{" "}
          <button type="button" className="text-white underline underline-offset-4" onClick={() => onChange(homeFrom(guess))}>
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
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1" aria-label="Places picked">
          {value.map((p) => (
            <li key={placeKey(p)}>
              <button
                type="button"
                onClick={() => onChange(value.filter((x) => placeKey(x) !== placeKey(p)))}
                aria-label={`Remove ${placeName(p)}`}
                className="inline-flex h-8 items-center gap-1.5 border-b border-white/40 text-[15px] text-white hover:border-white"
              >
                {placeName(p)}
                <XIcon className="h-3 w-3 text-[#a3a3a3]" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!full && ideas.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="text-[#a3a3a3]">Popular:</span>
          {ideas.slice(0, 5).map((p) => (
            <button
              key={placeKey(p)}
              type="button"
              onClick={() => add(p)}
              className="text-[#d4d4d4] underline-offset-4 hover:text-white hover:underline"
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

/** An ISO date `days` after `iso`. */
const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA");
};
/** The dates the When step fills in by itself: two weeks away, leaving on the first Saturday two months from today. */
export function suggestedDates(today: string): { startDate: string; latestReturn: string } {
  const out = addDays(today, 60);
  const saturday = addDays(out, (6 - new Date(`${out}T12:00:00`).getDay() + 7) % 7);
  return { startDate: saturday, latestReturn: addDays(saturday, 14) };
}

/** "When?": the day the trip starts and the day everyone has to be home. Both can wait. */
export function WhenFields({ id, startDate, latestReturn, onChange }: { id: string; startDate: string; latestReturn: string; onChange: (dates: { startDate?: string; latestReturn?: string }) => void }) {
  const today = useLocalToday();
  const backwards = Boolean(startDate && latestReturn && latestReturn <= startDate);
  // Autofill: with neither date answered, the step opens with a guess in both, said to be one. Once, when the step
  // opens and today's date is known (it isn't while the page hydrates).
  const [guessed, setGuessed] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!today || asked.current) return;
    asked.current = true;
    if (startDate || latestReturn) return;
    onChange(suggestedDates(today));
    setGuessed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);
  const field = `${LINE} [color-scheme:dark]`;
  return (
    <div>
      <div className="grid grid-cols-2 gap-5">
        <div>
          <FieldLabel htmlFor={`${id}-start`}>Leaving on</FieldLabel>
          <input id={`${id}-start`} type="date" value={startDate} min={today || undefined} onChange={(e) => onChange({ startDate: e.target.value })} className={field} />
        </div>
        <div>
          <FieldLabel htmlFor={`${id}-home`}>Home by</FieldLabel>
          <input id={`${id}-home`} type="date" value={latestReturn} min={startDate || today || undefined} onChange={(e) => onChange({ latestReturn: e.target.value })} className={field} />
        </div>
      </div>
      <p className={`mt-3 text-sm ${backwards ? "text-[#ff8a7a]" : "text-[#a3a3a3]"}`} role={backwards ? "alert" : undefined} data-testid="when-note">
        {backwards
          ? "Home by has to be after the day you leave."
          : guessed
            ? "Filled in with a guess: two weeks, a couple of months out. Change either, or clear them and Gadaboo pencils in a start and a length. You can change both on the trip."
            : "A rough guess is fine, and you can leave either one empty: Gadaboo pencils in a start about two months out and suggests a length. You can change both on the trip."}
      </p>
    </div>
  );
}

/** "Who's coming?": how many people, counting you. */
export function GroupField({ id, value, onChange }: { id: string; value: number | null; onChange: (n: number) => void }) {
  const n = value ?? 2;
  const set = (next: number) => onChange(Math.max(1, Math.min(MAX_TRAVELLERS, next)));
  // Autofill: unanswered, it is two of you, which the step says and keeps.
  useEffect(() => {
    if (value === null) onChange(2);
    // Once, when the step opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const round = "grid h-11 w-11 place-items-center rounded-full border border-white/25 text-xl text-white transition-colors hover:border-white disabled:opacity-30";
  return (
    <div>
      <FieldLabel htmlFor={id}>People going, counting you</FieldLabel>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={round} onClick={() => set(n - 1)} disabled={n <= 1} aria-label="One fewer">
          −
        </button>
        <output id={id} className="title w-14 text-center text-4xl leading-none tabular-nums text-white" aria-live="polite" data-testid="group-size">
          {n}
        </output>
        <button type="button" className={round} onClick={() => set(n + 1)} disabled={n >= MAX_TRAVELLERS} aria-label="One more">
          +
        </button>
        <span className="ml-2 flex flex-wrap gap-x-3 text-sm">
          {[2, 4, 6, 8].map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={value === k}
              onClick={() => set(k)}
              className={`underline-offset-4 ${value === k ? "text-white underline" : "text-[#a3a3a3] hover:text-white hover:underline"}`}
            >
              {k}
            </button>
          ))}
        </span>
      </div>
      <p className="mt-3 text-sm text-[#a3a3a3]">Not sure who&apos;s in yet? Keep the guess. Everyone joins later with one invite link.</p>
    </div>
  );
}
