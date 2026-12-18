"use client";

import type { City, SeedResult } from "@gadaboo/contracts";
import { INTERESTS, INTEREST_LABEL, PACES, PACE_LABEL, STYLE_LABELS, STYLE_MAX_FOR, STYLE_MIN, flightClassFactor, shortDate, type BudgetMode, type StyleKey } from "@gadaboo/rules";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { answeredTaste, useMyTaste } from "@/lib/taste-quiz";
import {
  MAX_MUST_DOS,
  addMustDo,
  addPlace,
  budgetRange,
  hasPlace,
  homeByTooEarly,
  isDayTrip,
  newDraft,
  perPersonBudget as budgetEach,
  readyMustDos,
  removeMustDo,
  removePlace,
  roughEstimate,
  setBudgetPer,
  stepOpen,
  toggleInterest,
  tripBody,
  tripNights,
  tripStepOk,
  typedAmount,
  updateMustDo,
  withSeed,
  withSignup,
  withTaste,
  withoutSignup,
  type Country,
  type NewTripDraft,
  type Place,
} from "@/lib/new-trip";
import { addSeedIdeas, clearSeed, ideasFrom, savePendingIdeas, seedPlacesLine, seedPrefill } from "@/lib/seed";
import { clearDraft, type SignupDraft } from "@/lib/signup-draft";
import { TasteQuizDialog } from "./taste-quiz";
import { keys } from "@/lib/queries";
import { routeHref } from "@/lib/routes";
import { cad, forGroup } from "./budget-panel";
import { CityField } from "./city-field";
import { Button, ErrorNote, Input, Label } from "./ui";
import { CityGuideBadge } from "./city-guide";
import { refreshAfter } from "@/lib/query-keys";

const STEPS = [
  { key: "trip", title: "The trip" },
  { key: "where", title: "Where" },
  { key: "group", title: "Group and budget" },
  { key: "comfort", title: "Comfort" },
  { key: "review", title: "Review" },
] as const;

const COMFORT: { key: StyleKey; label: string }[] = [
  { key: "flight", label: "Flights" },
  { key: "stay", label: "Where you sleep" },
  { key: "food", label: "What you eat" },
  { key: "activities", label: "What you do" },
];

const BUDGET_MODES: { mode: BudgetMode; title: string; detail: string }[] = [
  { mode: "set", title: "We have a number", detail: "I'll check the plan against it" },
  { mode: "flexible", title: "Flexible", detail: "I'll plan to your comfort levels and show you what it costs" },
  { mode: "unknown", title: "Not sure yet", detail: "I'll show you what a trip like this usually costs" },
];

const SECTION = "text-xs font-semibold text-ink-soft";

function Chip({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      onClick={onClick}
      className={`inline-flex h-8 items-center rounded-full border px-3 text-sm transition-colors ${on ? "border-ink bg-ink text-paper" : "border-line bg-card text-ink hover:border-ink-faint"}`}
    >
      {children}
    </button>
  );
}

/** A range input with its label and the current value spelled out. */
function Slider({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  valueText,
  ends,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
  valueText: string;
  ends?: [string, string];
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <span className="text-sm text-ink-soft" data-testid={`${id}-value`}>
          {valueText}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-1.5 w-full accent-[var(--color-accent)]"
      />
      {ends ? (
        <div className="flex justify-between text-[11px] text-ink-faint">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      ) : null}
    </div>
  );
}

/** One box that finds both countries and cities: a country lets Gadaboo choose the cities. */
function PlaceSearch({ onPick, taken }: { onPick: (p: Place) => void; taken: (p: Place) => boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const text = q.trim();
  const countries = useQuery({
    queryKey: keys.countries(text.toLowerCase()),
    queryFn: () => api<Country[]>(`/countries?q=${encodeURIComponent(text)}`),
    enabled: text.length >= 2,
    staleTime: 5 * 60_000,
  });
  const cities = useQuery({
    queryKey: keys.cities(text),
    queryFn: () => api<City[]>(`/cities?q=${encodeURIComponent(text)}&limit=8`),
    enabled: text.length >= 1,
    staleTime: 5 * 60_000,
  });
  const options: Place[] = [
    ...(countries.data ?? []).slice(0, 3).map((country) => ({ kind: "country" as const, country })),
    ...(cities.data ?? []).map((city) => ({ kind: "city" as const, city })),
  ].filter((p) => !taken(p));
  const pick = (p: Place) => {
    onPick(p);
    setQ("");
    setOpen(false);
    setActive(0);
  };
  const shown = open && Boolean(text) && options.length > 0;
  const at = Math.min(active, options.length - 1);
  return (
    <div className="relative">
      <Label htmlFor="trip-where">Places you want to go</Label>
      <Input
        id="trip-where"
        role="combobox"
        aria-expanded={shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={shown ? `${listId}-${at}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        value={q}
        placeholder="A city or a country: Kyoto, Vietnam…"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!options.length) return;
            e.preventDefault();
            setOpen(true);
            setActive((i) => (e.key === "ArrowDown" ? Math.min(options.length - 1, i + 1) : Math.max(0, i - 1)));
          } else if (e.key === "Enter" && options[at]) {
            e.preventDefault();
            pick(options[at]!);
          } else if (e.key === "Enter") e.preventDefault();
          else if (e.key === "Escape") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {shown ? (
        <ul role="listbox" id={listId} className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-line bg-card py-1 shadow-lg">
          {options.map((p, i) => (
            <li key={p.kind === "city" ? `c-${p.city.code}` : `n-${p.country.iso}`}>
              <button
                type="button"
                role="option"
                id={`${listId}-${i}`}
                aria-selected={i === at}
                tabIndex={-1}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper ${i === at ? "bg-paper" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
              >
                {p.kind === "city" ? (
                  <>
                    <span className="w-10 font-mono text-xs font-semibold">{p.city.code}</span>
                    <span className="flex-1">{p.city.name}</span>
                    <CityGuideBadge guide={p.city.guide} />
                    <span className="text-xs text-ink-faint">{p.city.countryName}</span>
                  </>
                ) : (
                  <>
                    <span className="w-10 font-mono text-xs font-semibold">{p.country.iso}</span>
                    <span className="flex-1">{p.country.name}</span>
                    <span className="text-xs text-ink-faint">Country · I&apos;ll pick the cities</span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Sent on `window` from outside the form (the first-trip welcome): open the form on its first step, cursor in the name. */
export const START_TRIP_EVENT = "gadaboo:start-trip";

/**
 * Starting a trip: a short quiz in five steps. The answers set the trip up (dates, home, group, comfort levels,
 * budget) and, unless the group turns it off, Gadaboo's planner drafts the first route from them: cities and
 * nights, neighbourhoods to stay in, ideas to vote on, flight estimates and a budget check.
 */
export function NewTripWizard({
  startOpen,
  seed = null,
  draft: signup = null,
  launcher = true,
}: {
  startOpen: boolean;
  seed?: SeedResult | null;
  /** What the person answered on the welcome page before they had an account: the form opens with it filled in. */
  draft?: SignupDraft | null;
  /** Show the "Plan a new trip" button while closed. Off where something else opens it with START_TRIP_EVENT. */
  launcher?: boolean;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  // Open by default only while there are no trips. The list can arrive after a stale, empty copy of it (saved for
  // offline before the first trip), so "no trips" is read each time rather than remembered from the first look.
  const [choice, setOpen] = useState<boolean | null>(null);
  const open = choice ?? startOpen;
  const [step, setStep] = useState(0);
  // Bumped by START_TRIP_EVENT; the effect below runs once the first step is drawn, so the name field is there.
  const [startAsked, setStartAsked] = useState(0);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onStart = () => {
      setOpen(true);
      setStep(0);
      setStartAsked((n) => n + 1);
    };
    window.addEventListener(START_TRIP_EVENT, onStart);
    return () => window.removeEventListener(START_TRIP_EVENT, onStart);
  }, []);
  useEffect(() => {
    if (!startAsked) return;
    nameField.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    nameField.current?.focus({ preventScroll: true });
  }, [startAsked]);
  // Everything the five steps hold; what it means and what it becomes is in lib/new-trip.
  const [draft, setDraft] = useState<NewTripDraft>(newDraft);
  const set = (patch: Partial<NewTripDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const { name, startDate, latestReturn, home, places, notes, interests, pace, mustDos, travellers, budgetMode, budgetPer, amount, style, plan } = draft;
  const [showMustDos, setShowMustDos] = useState(false);
  // A guest who hasn't taken the taste quiz gets it between creating the trip and setting it up (spec feature 6).
  const { isGuest } = useAuth();
  const mine = useMyTaste();
  const [quizThen, setQuizThen] = useState<string | null>(null);
  // Start from the person's own taste: their interests and pace, until they change them here.
  const prefilled = useRef(false);
  useEffect(() => {
    const taste = answeredTaste(mine.data);
    if (prefilled.current || !taste) return;
    prefilled.current = true;
    setDraft((d) => withTaste(d, taste));
  }, [mine.data]);

  // Started from a link or a screenshot (spec feature 5): its cities, places and notes, filled in once.
  const seeded = useRef<SeedResult | null>(null);
  useEffect(() => {
    if (!seed || seeded.current === seed) return;
    seeded.current = seed;
    setDraft((d) => withSeed(d, seed));
    // The seed's places come in as must-do rows; show them.
    if (seedPrefill(seed).mustDos.length) setShowMustDos(true);
    setOpen(true);
    // Below a list of trips the form opens out of sight; bring it up.
    requestAnimationFrame(() => document.querySelector('form[aria-label="Plan a new trip"]')?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [seed]);
  const seedIdeas = seed ? ideasFrom(seed) : null;

  // Signed up from the welcome page: where they are based, where to, when and how many, filled in once. Anything
  // already typed here stays.
  const drafted = useRef<SignupDraft | null>(null);
  const [fromDraft, setFromDraft] = useState(false);
  useEffect(() => {
    if (!signup || drafted.current === signup) return;
    drafted.current = signup;
    setDraft((d) => withSignup(d, signup));
    setFromDraft(true);
    setOpen(true);
  }, [signup]);

  const ready = readyMustDos(draft);
  const nights = tripNights(draft);
  // Today where the person is, as the date boxes write it.
  const todayLocal = new Date().toLocaleDateString("en-CA");
  const perPersonBudget = budgetEach(draft);
  // Home the same day is a day trip.
  const tripOk = tripStepOk(draft);
  const sameDay = isDayTrip(draft);
  // A rough figure for the review: days on the ground at these comfort levels, before flights.
  const rough = roughEstimate(draft);
  const budgetSlider = budgetRange(draft);

  const create = useMutation({
    mutationFn: async () => {
      const made = await api<{ id: string; routeId: string; setup?: string }>("/trips", { method: "POST", body: tripBody(draft) });
      // The places from the link become ideas: after setup when Gadaboo plans the trip, otherwise now.
      if (seedIdeas) {
        if (plan) savePendingIdeas(made.id, seedIdeas);
        else void addSeedIdeas(made.id, seedIdeas).catch(() => undefined);
      }
      if (seed) clearSeed();
      // The welcome page's answers have done their job.
      if (signup) clearDraft();
      return made;
    },
    onSuccess: ({ id, routeId }) => {
      refreshAfter(qc, { kind: "tripList" });
      if (plan && isGuest && mine.data && !mine.data.asked) setQuizThen(`/trips/${id}/setup`);
      else if (plan) router.push(`/trips/${id}/setup`);
      else router.push(ready.length ? routeHref(id, routeId) : `/trips/${id}`);
    },
  });

  const last = STEPS.length - 1;
  const go = (n: number) => setStep(Math.max(0, Math.min(last, n)));

  // Before the wizard's own open state: a guest's first trip makes the list non-empty, which closes the wizard.
  if (quizThen) {
    return <TasteQuizDialog intro="Before Gadaboo plans it, a minute on what you like. Skip anything." onClose={() => router.push(quizThen)} />;
  }

  if (!open) {
    if (!launcher) return null;
    return (
      <Button
        variant="primary"
        onClick={() => {
          setOpen(true);
          // Below a list of trips the form opens out of sight; bring it up.
          requestAnimationFrame(() => document.querySelector('form[aria-label="Plan a new trip"]')?.scrollIntoView({ behavior: "smooth", block: "start" }));
        }}
        aria-expanded={false}
      >
        Plan a new trip
      </Button>
    );
  }

  const sliderFor = (key: StyleKey, label: string) => {
    const level = Math.round(style[key]);
    const labels = STYLE_LABELS[key];
    return (
      <Slider
        key={key}
        id={`quiz-${key}`}
        label={label}
        value={level}
        min={STYLE_MIN}
        max={STYLE_MAX_FOR[key]}
        onChange={(n) => setDraft((d) => ({ ...d, style: { ...d.style, [key]: n } }))}
        valueText={labels[level - 1] ?? ""}
        ends={[labels[0]!, labels.at(-1)!]}
      />
    );
  };

  return (
    <form
      className="scroll-mt-4 rounded-2xl border border-line bg-card"
      aria-label="Plan a new trip"
      onSubmit={(e) => {
        e.preventDefault();
        if (step < last) {
          if (tripOk) go(step + 1);
        } else create.mutate();
      }}
    >
      <ol className="flex gap-1 overflow-x-auto border-b border-line px-3 py-2.5 sm:px-4" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s.key}>
            <button
              type="button"
              onClick={() => (stepOpen(draft, i) ? go(i) : undefined)}
              disabled={!stepOpen(draft, i)}
              aria-current={i === step ? "step" : undefined}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${i === step ? "bg-ink text-paper" : i < step ? "text-ink hover:bg-paper-2" : "text-ink-soft hover:bg-paper-2"}`}
            >
              <span className={`grid h-4 w-4 place-items-center rounded-full font-mono text-[10px] ${i === step ? "bg-paper text-ink" : "bg-paper-2"}`}>{i + 1}</span>
              {s.title}
            </button>
          </li>
        ))}
      </ol>

      <div className="space-y-5 p-4 sm:p-5">
        {seed ? (
          <p className="rounded-xl border border-line bg-paper px-3 py-2 text-sm" role="status" data-testid="seed-banner">
            Started from your link.{" "}
            {seedIdeas ? seedPlacesLine(seedIdeas) : "Check the cities, then pick your dates."}
          </p>
        ) : null}
        {fromDraft && !seed ? (
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-paper px-3 py-2 text-sm" role="status" data-testid="draft-banner">
            <span>I filled in what you told me on the way in. Check each step and change anything.</span>
            <button
              type="button"
              className="shrink-0 text-xs font-semibold text-sky underline-offset-2 hover:underline"
              onClick={() => {
                clearDraft();
                setFromDraft(false);
                setDraft(withoutSignup);
              }}
            >
              Start empty
            </button>
          </p>
        ) : null}
        {step === 0 ? (
          <>
            <div>
              <Label htmlFor="trip-name">Trip name</Label>
              <Input ref={nameField} id="trip-name" value={name} onChange={(e) => set({ name: e.target.value })} placeholder="Japan in the spring" required autoFocus={!startOpen} />
            </div>
            <fieldset className="space-y-2">
              <legend className={SECTION}>When</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="trip-start">Starts</Label>
                  {/* The calendar opens on today and greys out the past: a new trip starts today or later. */}
                  <Input id="trip-start" type="date" value={startDate} min={todayLocal} onChange={(e) => set({ startDate: e.target.value })} required />
                </div>
                <div>
                  <Label htmlFor="trip-latest">Home by (optional)</Label>
                  <Input id="trip-latest" type="date" value={latestReturn} min={startDate || undefined} onChange={(e) => set({ latestReturn: e.target.value })} />
                </div>
              </div>
              <p className="text-xs text-ink-faint">
                {startDate && startDate < todayLocal ? (
                  // A date can still be typed in. Not an error (a trip already under way is fair), but worth a word.
                  <span className="text-warn" data-testid="start-in-past">
                    {shortDate(startDate)}, {startDate.slice(0, 4)} has already passed. Check the year.{" "}
                  </span>
                ) : null}
                {sameDay
                  ? "A day trip: out and back the same day."
                  : nights
                  ? `Up to ${nights} nights. I'll plan to fit, and if a route runs past ${shortDate(latestReturn)}, I'll flag it with ways to fix it.`
                  : homeByTooEarly(draft)
                    ? "Home by can't be before the start."
                    : "If you need to be home by a certain day, set it here. Otherwise I'll suggest a length."}
              </p>
            </fieldset>
            <CityField id="trip-home" label="Home city (optional)" value={home} onChange={(city) => set({ home: city })} placeholder="Toronto" hint="I'll use this to estimate getting there and back." />
          </>
        ) : null}

        {step === 1 ? (
          <>
            <div className="space-y-2">
              <PlaceSearch onPick={(p) => setDraft((d) => addPlace(d, p))} taken={(p) => hasPlace(draft, p)} />
              {places.length ? (
                <ul className="flex flex-wrap gap-1.5" aria-label="Places picked">
                  {places.map((p) => {
                    const label = p.kind === "city" ? p.city.name : `${p.country.name} (any cities)`;
                    return (
                      <li key={p.kind === "city" ? p.city.code : p.country.iso} className="inline-flex h-8 items-center gap-1 rounded-full bg-paper-2 pl-3 pr-1 text-sm">
                        {label}
                        <button type="button" className="grid h-6 w-6 place-items-center rounded-full text-ink-soft hover:bg-card hover:text-ink" aria-label={`Remove ${label}`} onClick={() => setDraft((d) => removePlace(d, p))}>
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-ink-faint">Name a few cities, or just a country and I&apos;ll choose the cities. You can also leave this empty and add stops yourself later.</p>
              )}
            </div>

            <div>
              <Label htmlFor="trip-notes">Anything else? (optional)</Label>
              <textarea
                id="trip-notes"
                value={notes}
                maxLength={500}
                onChange={(e) => set({ notes: e.target.value })}
                rows={2}
                placeholder="A few beach days at the end, no early starts, one of us is vegetarian…"
                className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-ink-soft focus:outline-none"
              />
            </div>

            <fieldset className="space-y-2">
              <legend className={SECTION}>What you&apos;re into</legend>
              <div className="flex flex-wrap gap-1.5">
                {INTERESTS.map((i) => (
                  <Chip key={i} on={interests.includes(i)} onClick={() => setDraft((d) => toggleInterest(d, i))}>
                    {INTEREST_LABEL[i]}
                  </Chip>
                ))}
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className={SECTION}>Pace</legend>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Pace">
                {PACES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="radio"
                    aria-checked={pace === p}
                    onClick={() => set({ pace: p })}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${pace === p ? "border-ink bg-paper ring-1 ring-ink" : "border-line hover:border-ink-faint"}`}
                  >
                    <span className="block text-sm font-semibold">{PACE_LABEL[p].title}</span>
                    <span className="block text-xs text-ink-soft">{PACE_LABEL[p].detail}</span>
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className={SECTION}>Must-dos (optional)</legend>
              {!showMustDos && !mustDos.length ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setShowMustDos(true);
                    setDraft((d) => addMustDo({ ...d, mustDos: [] }));
                  }}
                >
                  Add a must-do
                </Button>
              ) : (
                <>
                  <p className="text-xs text-ink-faint">Anything on a fixed date you&apos;re building the trip around, like a festival, a match or a wedding. I&apos;ll plan the route so you&apos;re in the right city for each one.</p>
                  {seedIdeas ? (
                    <p className="text-xs text-ink-soft" data-testid="seed-must-do-hint">
                      These are the places from your link. Give one a date to make it a must-do. The rest become ideas once the trip is set up.
                    </p>
                  ) : null}
                  <ul className="space-y-2" data-testid="must-dos">
                    {mustDos.map((m, i) => (
                      <li key={m.key} className="grid gap-2 rounded-xl bg-paper p-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_8.5rem_8.5rem_auto] sm:items-end">
                        <CityField id={`must-city-${m.key}`} label="City" value={m.city} onChange={(city) => setDraft((d) => updateMustDo(d, m.key, { city }))} placeholder="Kyoto" />
                        <div>
                          <Label htmlFor={`must-title-${m.key}`}>What</Label>
                          <Input id={`must-title-${m.key}`} value={m.title} onChange={(e) => setDraft((d) => updateMustDo(d, m.key, { title: e.target.value }))} placeholder="Aoi Matsuri" />
                        </div>
                        <div>
                          <Label htmlFor={`must-from-${m.key}`}>On</Label>
                          <Input id={`must-from-${m.key}`} type="date" value={m.from} min={startDate || undefined} onChange={(e) => setDraft((d) => updateMustDo(d, m.key, { from: e.target.value }))} />
                        </div>
                        <div>
                          <Label htmlFor={`must-to-${m.key}`}>Until (optional)</Label>
                          <Input id={`must-to-${m.key}`} type="date" value={m.to} min={m.from || undefined} onChange={(e) => setDraft((d) => updateMustDo(d, m.key, { to: e.target.value }))} />
                        </div>
                        <Button variant="ghost" size="sm" onClick={() => setDraft((d) => removeMustDo(d, m.key))} aria-label={`Remove must-do ${i + 1}`}>
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button size="sm" onClick={() => setDraft(addMustDo)} disabled={mustDos.length >= MAX_MUST_DOS}>
                    Add another must-do
                  </Button>
                </>
              )}
            </fieldset>
          </>
        ) : null}

        {step === 2 ? (
          <>
            <Slider
              id="quiz-travellers"
              label="Group size"
              value={travellers}
              min={1}
              max={20}
              onChange={(n) => set({ travellers: n })}
              valueText={travellers === 1 ? "Just me" : `${travellers} people`}
              ends={["Solo", "20"]}
            />
            <fieldset className="space-y-2">
              <legend className={SECTION}>Budget</legend>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Budget">
                {BUDGET_MODES.map((b) => (
                  <button
                    key={b.mode}
                    type="button"
                    role="radio"
                    aria-checked={budgetMode === b.mode}
                    onClick={() => set({ budgetMode: b.mode })}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${budgetMode === b.mode ? "border-ink bg-paper ring-1 ring-ink" : "border-line hover:border-ink-faint"}`}
                  >
                    <span className="block text-sm font-semibold">{b.title}</span>
                    <span className="block text-xs text-ink-soft">{b.detail}</span>
                  </button>
                ))}
              </div>
              {budgetMode === "set" ? (
                <div className="space-y-3 rounded-xl bg-paper p-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Budget is for">
                    <span className="text-ink-soft">The number is</span>
                    {(["person", "group"] as const).map((p) => (
                      <Chip
                        key={p}
                        on={budgetPer === p}
                        // Keeps the same money when switching: a group figure is the per-person one times the group.
                        onClick={() => setDraft((d) => setBudgetPer(d, p))}
                      >
                        {p === "person" ? "per person" : "for the whole group"}
                      </Chip>
                    ))}
                  </div>
                  <Slider
                    id="quiz-budget"
                    label={budgetPer === "person" ? "Budget per person" : "Budget for the group"}
                    value={amount}
                    min={budgetSlider.min}
                    max={budgetSlider.max}
                    step={budgetSlider.step}
                    onChange={(n) => set({ amount: n })}
                    valueText={cad(amount)}
                  />
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="w-40">
                      <Label htmlFor="quiz-budget-amount">Or type it (CAD)</Label>
                      <Input id="quiz-budget-amount" type="number" inputMode="numeric" min={1} step="any" value={amount} onChange={(e) => set({ amount: typedAmount(e.target.value) })} />
                    </div>
                    {travellers > 1 && perPersonBudget ? (
                      <p className="pb-2 text-xs text-ink-soft">
                        {budgetPer === "group" ? `${cad(perPersonBudget)} each` : `${cad(perPersonBudget * travellers)} ${forGroup(travellers)}`}
                      </p>
                    ) : null}
                  </div>
                  <p className="text-xs text-ink-faint">Everything: flights, stays, food and things to do.</p>
                </div>
              ) : null}
            </fieldset>
          </>
        ) : null}

        {step === 3 ? (
          <>
            <p className="text-sm text-ink-soft">How comfortable do you want the trip to be? I use these for the cost estimate and for what I suggest. Anyone can change them later on the route.</p>
            <div className="space-y-4">{COMFORT.map(({ key, label }) => sliderFor(key, label))}</div>
            <div className="rounded-xl bg-paper px-3 py-2.5 text-sm" data-testid="quiz-daily">
              {rough.dayTotal ? (
                <>
                  About <span className="font-mono font-semibold">{cad(rough.dayTotal)}</span> a day per person on the ground
                  {rough.countryName ? ` in ${rough.countryName}` : ""}
                  {style.flight > 1 ? `, and flights at roughly ${flightClassFactor(style.flight).toFixed(1)}× economy fares` : ""}.
                </>
              ) : (
                <>Pick a place on the Where step to see what a day costs at these levels.</>
              )}
            </div>
          </>
        ) : null}

        {step === 4 ? (
          <>
            <dl className="divide-y divide-line rounded-xl border border-line text-sm" data-testid="quiz-review">
              {[
                ["Trip", `${name.trim() || "Untitled"} · from ${startDate ? shortDate(startDate) : "?"}${latestReturn ? ` · home by ${shortDate(latestReturn)}` : ""}`, 0],
                ["Home city", home ? home.name : "Not set (no travel estimates from home)", 0],
                ["Where", places.length ? places.map((p) => (p.kind === "city" ? p.city.name : p.country.name)).join(", ") : "Not chosen yet", 1],
                ["Into", interests.length ? interests.map((i) => INTEREST_LABEL[i]).join(", ") : "Anything", 1],
                ["Pace", PACE_LABEL[pace].title, 1],
                ...(ready.length ? [["Must-dos", ready.map((m) => `${m.title.trim()} (${m.city.name}, ${shortDate(m.from)})`).join("; "), 1] as const] : []),
                ["Group", travellers === 1 ? "Just me" : `${travellers} people`, 2],
                ["Budget", budgetMode === "set" ? `${cad(amount)} ${budgetPer === "person" ? "per person" : "for the group"}` : budgetMode === "flexible" ? "Flexible" : "Not sure yet", 2],
                // All four choices from the comfort step: the fourth (what you do there) was left out of the summary.
                [
                  "Comfort",
                  (["flight", "stay", "food", "activities"] as const).map((k) => STYLE_LABELS[k][style[k] - 1]).filter(Boolean).join(" · "),
                  3,
                ],
              ].map(([k, v, s]) => (
                <div key={k as string} className="flex items-start gap-3 px-3 py-2">
                  <dt className="w-24 shrink-0 text-ink-soft">{k}</dt>
                  <dd className="min-w-0 flex-1">{v}</dd>
                  <button type="button" className="text-xs text-ink-soft underline-offset-2 hover:text-ink hover:underline" onClick={() => go(s as number)} aria-label={`Change ${String(k).toLowerCase()}`}>
                    Change
                  </button>
                </div>
              ))}
            </dl>
            {rough.groundPerPerson ? (
              <p className="text-xs text-ink-soft">
                Rough guide: about {cad(Math.round(rough.groundPerPerson / (rough.dayTrip ? 10 : 50)) * (rough.dayTrip ? 10 : 50))} per person for{" "}
                {rough.dayTrip ? "the day out" : `${rough.nights} nights on the ground`}, before getting there.
                {rough.overBudget ? " That's over your budget, so I'll look for cheaper options." : ""}
              </p>
            ) : null}
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-accent)]" checked={plan} onChange={(e) => set({ plan: e.target.checked })} />
              <span>
                <span className="block text-sm font-semibold">Let Gadaboo set it up</span>
                <span className="block text-xs text-ink-soft">
                  I&apos;ll draft a route with nights in each city, pick neighbourhoods to stay in, add ideas to vote on, and estimate flights and the budget. It takes about a minute, and you can change all of it afterwards.
                </span>
              </span>
            </label>
          </>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3 sm:px-5">
        {step > 0 ? (
          <Button variant="ghost" onClick={() => go(step - 1)}>
            Back
          </Button>
        ) : null}
        {step < last ? (
          <Button type="submit" variant="primary" disabled={!tripOk}>
            Next: {STEPS[step + 1]!.title}
          </Button>
        ) : (
          <Button type="submit" variant="primary" disabled={create.isPending || !tripOk}>
            {create.isPending
              ? "Creating…"
              : plan
                ? "Create trip and set it up"
                : ready.length
                  ? `Create trip and draft a route (${ready.length} must-do${ready.length === 1 ? "" : "s"})`
                  : "Create trip"}
          </Button>
        )}
        {step > 0 && step < last && tripOk ? (
          <Button variant="ghost" onClick={() => go(last)}>
            Skip to review
          </Button>
        ) : null}
        <span className="ml-auto" />
        {!startOpen ? (
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        ) : null}
      </div>
      {create.error ? (
        <div className="px-4 pb-4 sm:px-5">
          <ErrorNote error={create.error} />
        </div>
      ) : null}
    </form>
  );
}
