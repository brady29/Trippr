import type { City, SeedResult, Taste, TripSetupInput } from "@gadaboo/contracts";
import {
  DEFAULT_BUDGET_STYLE,
  PACE_NIGHTS,
  budgetPerPerson,
  dailyEstimateCad,
  daysBetween,
  guessTripShape,
  type BudgetMode,
  type BudgetStyle,
  type Interest,
  type QuizBudget,
  type TripPace,
  type TripShape,
} from "@gadaboo/rules";
import { seedPrefill } from "./seed";
import { autoPlanDates, draftTripName, type SignupDraft } from "./signup-draft";

/**
 * The new-trip wizard's draft: what the five steps hold while someone fills them in, and what it becomes when the
 * trip is made (the Trip, its Trip setup answers and its Must-dos). Nothing here knows about the screen.
 */

/** A Must-do row as typed. Only rows with a city, a title and a date are sent. */
export interface MustDoRow {
  key: number;
  city: City | null;
  title: string;
  from: string;
  to: string;
}

export interface Country {
  iso: string;
  name: string;
  cities: number;
}

/** Somewhere the group wants to go: a city, or a country where Gadaboo chooses the cities. */
export type Place = { kind: "city"; city: City } | { kind: "country"; country: Country };

export interface NewTripDraft {
  // The trip
  name: string;
  startDate: string;
  latestReturn: string;
  home: City | null;
  // Where
  places: Place[];
  notes: string;
  interests: Interest[];
  pace: TripPace;
  mustDos: MustDoRow[];
  /** The key the next Must-do row gets: keys are never reused, so a removed row's fields don't come back. */
  nextKey: number;
  // Group and budget
  travellers: number;
  budgetMode: BudgetMode;
  budgetPer: "person" | "group";
  /** CAD, per person or for the group as `budgetPer` says. Only sent when the mode is "set". */
  amount: number;
  // Comfort
  style: BudgetStyle;
  // Review
  /** Let Gadaboo set the trip up after it is made. */
  plan: boolean;
}

/** Budget slider steps: per person, or for the whole group. */
export const PERSON_STEP = 250;
export const PERSON_MAX = 25_000;
/** The most places, and the most Must-dos, one trip starts with. */
export const MAX_PLACES = 12;
export const MAX_MUST_DOS = 12;

export function newDraft(): NewTripDraft {
  return {
    name: "",
    startDate: "",
    latestReturn: "",
    home: null,
    places: [],
    notes: "",
    interests: [],
    pace: "balanced",
    mustDos: [],
    nextKey: 1,
    travellers: 2,
    budgetMode: "unknown",
    budgetPer: "person",
    amount: 4000,
    style: DEFAULT_BUDGET_STYLE,
    plan: true,
  };
}

// --- prefill ------------------------------------------------------------------------------------------------

/** Start from the person's own taste: their interests (unless some are picked already) and their pace. */
export function withTaste(draft: NewTripDraft, taste: Pick<Taste, "tags" | "pace">): NewTripDraft {
  return {
    ...draft,
    interests: taste.tags.length && !draft.interests.length ? taste.tags : draft.interests,
    pace: taste.pace ? taste.pace : draft.pace,
  };
}

/**
 * Started from a link or a screenshot: its cities, places and notes. A name or notes already typed are kept; the
 * places are replaced by the seed's cities, and the Must-do rows by the seed's places when it has any.
 */
export function withSeed(draft: NewTripDraft, seed: SeedResult): NewTripDraft {
  const p = seedPrefill(seed);
  const rows = p.mustDos.map((m, i) => ({ key: draft.nextKey + i, city: m.city, title: m.title, from: "", to: "" }));
  return {
    ...draft,
    name: draft.name || p.name,
    places: p.cities.map((city) => ({ kind: "city" as const, city })),
    notes: draft.notes || p.notes,
    ...(rows.length ? { mustDos: rows, nextKey: draft.nextKey + rows.length } : {}),
  };
}

/**
 * Signed up from the welcome page: where they are based, where to, when and how many. Anything already typed here
 * stays, except the group size, which the welcome page's answer replaces.
 */
export function withSignup(draft: NewTripDraft, signup: SignupDraft): NewTripDraft {
  return {
    ...draft,
    name: draft.name || draftTripName(signup),
    home: signup.home ? (draft.home ?? signup.home.city) : draft.home,
    places: signup.places.length && !draft.places.length ? signup.places : draft.places,
    startDate: signup.startDate ? draft.startDate || signup.startDate : draft.startDate,
    latestReturn: signup.latestReturn ? draft.latestReturn || signup.latestReturn : draft.latestReturn,
    travellers: signup.travellers ? signup.travellers : draft.travellers,
  };
}

/**
 * The first trip made straight from the welcome page's answers, for Gadaboo to plan without the form: the answers on
 * an empty draft, with planning on. A start left empty is pencilled in (autoPlanDates; `today` is the person's own
 * date). Interests, pace, budget and comfort start at their defaults; the planner works from those, and the group
 * changes the plan afterwards.
 */
export function signupTripDraft(signup: SignupDraft, today: string): NewTripDraft {
  const draft = withSignup(newDraft(), { ...signup, ...autoPlanDates(signup, today) });
  return { ...draft, name: draft.name || "My first trip", plan: true };
}

/** "Start empty" after a welcome-page prefill: the answers it fills in go back to their start. The rest is kept. */
export function withoutSignup(draft: NewTripDraft): NewTripDraft {
  const empty = newDraft();
  return { ...draft, name: empty.name, home: empty.home, places: empty.places, startDate: empty.startDate, latestReturn: empty.latestReturn, travellers: empty.travellers };
}

// --- editing ------------------------------------------------------------------------------------------------

export const samePlace = (a: Place, b: Place) =>
  a.kind === "city" && b.kind === "city" ? a.city.code === b.city.code : a.kind === "country" && b.kind === "country" ? a.country.iso === b.country.iso : false;

export const hasPlace = (draft: NewTripDraft, place: Place) => draft.places.some((x) => samePlace(x, place));

/** Adds a place once, up to the limit. */
export function addPlace(draft: NewTripDraft, place: Place): NewTripDraft {
  return hasPlace(draft, place) || draft.places.length >= MAX_PLACES ? draft : { ...draft, places: [...draft.places, place] };
}

export function removePlace(draft: NewTripDraft, place: Place): NewTripDraft {
  return { ...draft, places: draft.places.filter((x) => !samePlace(x, place)) };
}

export function toggleInterest(draft: NewTripDraft, interest: Interest): NewTripDraft {
  return { ...draft, interests: draft.interests.includes(interest) ? draft.interests.filter((x) => x !== interest) : [...draft.interests, interest] };
}

/** Adds an empty Must-do row. */
export function addMustDo(draft: NewTripDraft): NewTripDraft {
  return { ...draft, mustDos: [...draft.mustDos, { key: draft.nextKey, city: null, title: "", from: "", to: "" }], nextKey: draft.nextKey + 1 };
}

export function updateMustDo(draft: NewTripDraft, key: number, patch: Partial<Omit<MustDoRow, "key">>): NewTripDraft {
  return { ...draft, mustDos: draft.mustDos.map((m) => (m.key === key ? { ...m, ...patch } : m)) };
}

export function removeMustDo(draft: NewTripDraft, key: number): NewTripDraft {
  return { ...draft, mustDos: draft.mustDos.filter((m) => m.key !== key) };
}

/**
 * Says whether the budget is per person or for the group, keeping the same money: a group figure is the per-person
 * one times the group, to the nearest slider step.
 */
export function setBudgetPer(draft: NewTripDraft, per: "person" | "group"): NewTripDraft {
  if (per === draft.budgetPer) return draft;
  const amount = per === "group" ? draft.amount * draft.travellers : draft.amount / draft.travellers;
  return { ...draft, budgetPer: per, amount: Math.max(PERSON_STEP, Math.round(amount / PERSON_STEP) * PERSON_STEP) };
}

/** The amount as typed in the box: at least a dollar. */
export const typedAmount = (text: string) => Math.max(1, Number(text) || 1);

/** The top of the budget slider, and its step. */
export function budgetRange(draft: Pick<NewTripDraft, "budgetPer" | "travellers">): { min: number; max: number; step: number } {
  return draft.budgetPer === "person"
    ? { min: PERSON_STEP, max: PERSON_MAX, step: PERSON_STEP }
    : { min: PERSON_STEP, max: PERSON_MAX * Math.max(2, draft.travellers), step: PERSON_STEP * 2 };
}

// --- what the draft says ------------------------------------------------------------------------------------

export const cityPlaces = (draft: NewTripDraft): City[] => draft.places.flatMap((p) => (p.kind === "city" ? [p.city] : []));
export const countryPlaces = (draft: NewTripDraft): Country[] => draft.places.flatMap((p) => (p.kind === "country" ? [p.country] : []));

/** A Must-do row that is filled in enough to send. */
export type ReadyMustDo = MustDoRow & { city: City };

/** The Must-do rows with a city, a title and a date. The others are left out of the trip without a word. */
export const readyMustDos = (draft: NewTripDraft): ReadyMustDo[] => draft.mustDos.filter((m): m is ReadyMustDo => Boolean(m.city && m.title.trim() && m.from));

/** Nights between the start and "home by", or null when there is no "home by" after the start. */
export function tripNights(draft: Pick<NewTripDraft, "startDate" | "latestReturn">): number | null {
  return draft.startDate && draft.latestReturn && draft.latestReturn > draft.startDate ? daysBetween(draft.startDate, draft.latestReturn) : null;
}

/** Home the same day as the start: a day trip. */
export const isDayTrip = (draft: Pick<NewTripDraft, "startDate" | "latestReturn">) => Boolean(draft.startDate && draft.latestReturn === draft.startDate);

/** "Home by" is set and is before the start. */
export const homeByTooEarly = (draft: Pick<NewTripDraft, "startDate" | "latestReturn">) => Boolean(draft.latestReturn && draft.startDate && draft.latestReturn < draft.startDate);

/** The first step is complete: a name, a start date, and a "home by" on or after it when there is one. */
export function tripStepOk(draft: Pick<NewTripDraft, "name" | "startDate" | "latestReturn">): boolean {
  return Boolean(draft.name.trim() && draft.startDate && (!draft.latestReturn || draft.latestReturn >= draft.startDate));
}

/**
 * Whether a step (0 is "The trip") can be shown. Only the first step has anything required, so every later step
 * opens once it is complete, and the trip can be made from then on.
 */
export const stepOpen = (draft: NewTripDraft, step: number) => step === 0 || tripStepOk(draft);

/** The budget as the Trip setup answers hold it: the amount only when the group named one. */
export function draftBudget(draft: Pick<NewTripDraft, "budgetMode" | "budgetPer" | "amount">): QuizBudget & { amountCad: number | null; per: "person" | "group" } {
  return { mode: draft.budgetMode, amountCad: draft.budgetMode === "set" ? draft.amount : null, per: draft.budgetPer };
}

/** The budget per person in CAD, or null when the group didn't set one. */
export const perPersonBudget = (draft: NewTripDraft) => budgetPerPerson(draftBudget(draft), draft.travellers);

export interface RoughEstimate {
  /** The country the daily figure is for: the first city's, else the first country, else the first Must-do's. */
  countryIso: string | null;
  countryName: string | null;
  /** One person's day on the ground at these comfort levels, CAD. Null until a place is known. */
  dayTotal: number | null;
  /** The trip's nights, or a guess from the pace and the places when there is no "home by". */
  nights: number;
  /** Home the same day: the figure is one day out, with no stay. */
  dayTrip: boolean;
  /** One person's days on the ground for those nights (or the day out), before getting there. */
  groundPerPerson: number | null;
  /** The group's budget is below the ground cost alone. */
  overBudget: boolean;
}

/** A rough figure for the comfort and review steps: days on the ground at these comfort levels, before flights. */
export function roughEstimate(draft: NewTripDraft): RoughEstimate {
  const cities = cityPlaces(draft);
  const countries = countryPlaces(draft);
  const ready = readyMustDos(draft);
  const countryIso = cities[0]?.countryIso ?? countries[0]?.iso ?? ready[0]?.city.countryIso ?? null;
  const day = countryIso ? dailyEstimateCad(countryIso, draft.style) : null;
  const dayTotal = day ? day.stay + day.food + day.activities + day.local : null;
  const nights = tripNights(draft) ?? Math.max(7, PACE_NIGHTS[draft.pace] * Math.max(1, cities.length + countries.length * 2));
  const dayTrip = isDayTrip(draft);
  // A day trip is one day out: food, getting around and things to do, with no stay.
  const groundPerPerson = day && dayTotal ? (dayTrip ? day.food + day.activities + day.local : dayTotal * nights) : null;
  const each = perPersonBudget(draft);
  return {
    countryIso,
    countryName: countryIso ? (cities[0]?.countryName ?? countries[0]?.name ?? ready[0]?.city.countryName ?? countryIso) : null,
    dayTotal,
    nights,
    dayTrip,
    groundPerPerson,
    overBudget: Boolean(groundPerPerson && each && each < groundPerPerson),
  };
}

// --- what is sent -------------------------------------------------------------------------------------------

/** The body of POST /trips: the Trip, its Comfort style, its Must-dos and the Trip setup answers. */
export interface NewTripBody {
  name: string;
  startDate: string;
  shape: TripShape;
  travellers: number;
  homeCity?: string;
  homeCityCode?: string;
  latestReturn?: string;
  mustDos?: { cityCode: string; title: string; from: string; to: string }[];
  styleStay: number;
  styleFood: number;
  styleActivities: number;
  styleFlight: number;
  setup: TripSetupInput;
}

/** The Trip setup answers: where, what the group is into, the pace, the budget, and whether Gadaboo plans it. */
export function setupAnswers(draft: NewTripDraft): TripSetupInput {
  return {
    cityCodes: cityPlaces(draft).map((c) => c.code),
    countries: countryPlaces(draft).map((c) => c.iso),
    notes: draft.notes.trim(),
    interests: draft.interests,
    pace: draft.pace,
    budget: draftBudget(draft),
    plan: draft.plan,
  };
}

/** A Must-do as it is sent. It ends on the day it starts unless a later day was given. */
export function mustDoBody(row: ReadyMustDo): { cityCode: string; title: string; from: string; to: string } {
  return { cityCode: row.city.code, title: row.title.trim(), from: row.from, to: row.to && row.to >= row.from ? row.to : row.from };
}

/** The places named so far for guessing the kind of trip: cities and Must-do cities once each, a country as two. */
export function namedPlaces(draft: NewTripDraft): number {
  return new Set([...cityPlaces(draft).map((c) => c.code), ...readyMustDos(draft).map((m) => m.city.code)]).size + countryPlaces(draft).length * 2;
}

export function tripBody(draft: NewTripDraft): NewTripBody {
  const ready = readyMustDos(draft);
  return {
    name: draft.name.trim(),
    startDate: draft.startDate,
    shape: guessTripShape({ startDate: draft.startDate, latestReturn: draft.latestReturn, places: namedPlaces(draft) }),
    travellers: draft.travellers,
    ...(draft.home ? { homeCity: draft.home.name, homeCityCode: draft.home.code } : {}),
    ...(draft.latestReturn ? { latestReturn: draft.latestReturn } : {}),
    ...(ready.length ? { mustDos: ready.map(mustDoBody) } : {}),
    styleStay: draft.style.stay,
    styleFood: draft.style.food,
    styleActivities: draft.style.activities,
    styleFlight: draft.style.flight,
    setup: setupAnswers(draft),
  };
}
