import {
  AREA_VIBES,
  createActivityBody,
  createAreaBody,
  type AreaVibe,
  type PlannerKind,
  type SetupFlight,
  type SetupStop,
  type TripSetupResult,
} from "@gadaboo/contracts";
import {
  addDays,
  distanceKm,
  fitRoute,
  mustDoDay,
  type MustDo,
  type TripPace,
  type TripShape,
} from "@gadaboo/rules";
import type { ModelErrorReason } from "../../ai";
import type { StepEvent } from "./progress";
import { listOf } from "./rules-planner";
import type { KnownArea } from "./tools";
import type { Plan } from "./types";

/**
 * The pure core of Trip setup: given what the trip is (the Brief), what the planners answered so far (the
 * Attempts) and the places those answers name (Places), it says what to do next (ask a planner, stop, or settle on
 * a plan) and, once the plan is written, what the result says. No clock, no storage, no model: the shell around it
 * runs the planners, looks the places up, writes the plan and prices it.
 */

/** A city Gadaboo knows. */
export interface Place {
  code: string;
  name: string;
  countryIso: string;
  lat: number;
  lon: number;
}

/**
 * Every city code the must-dos and every attempt's plan name, looked up: null for a code Gadaboo doesn't know. A code
 * missing from the map is the shell's mistake, and throws.
 */
export type Places = ReadonlyMap<string, Place | null>;

/** The trip, as the setup needs it. */
export interface Brief {
  startDate: string;
  latestReturn: string | null;
  /** A tour, a stay or a day trip: a stay keeps one place and a day trip has no nights. */
  shape: TripShape;
  travellers: number;
  pace: TripPace;
  home: Place | null;
  /** What the group picked in the quiz. */
  picked: { cityCodes: string[]; countries: string[] };
  mustDos: MustDo[];
  /** The trip's budget per person, or the one the quiz implies; null when neither is set. */
  budgetPerPerson: number | null;
  /** Whether the trip itself already has a budget (otherwise the quiz's is saved onto it). */
  tripHasBudget: boolean;
  /** The trip's current route and how many stops it has; null when it has none. */
  currentRoute: { id: string; stops: number } | null;
  /** Neighbourhoods Gadaboo already suggests in a city. */
  knownAreas: (cityCode: string) => KnownArea[];
  /** Whether an AI planner is configured. */
  hasModel: boolean;
}

/** Why a model's answer couldn't be used. */
export type FailReason = ModelErrorReason | "error";

/** One planner's turn: its plan, or (the AI planner only) why it failed, with the planner's message. */
export type Attempt =
  | { planner: PlannerKind; model: string | null; plan: Plan }
  | { planner: "gemini"; model: string; failed: FailReason; message: string };

export type Next =
  | { kind: "ask"; planner: PlannerKind }
  | { kind: "stop"; error: string }
  | { kind: "settled"; plan: Settled };

export interface SettledStop {
  cityCode: string;
  cityName: string;
  countryIso: string;
  nights: number;
  /** Arrival date. */
  arrive: string;
  why: string | null;
  /** The must-dos this stop is there for, with the stop's day each falls on (1 is the arrival day). */
  mustDos: (MustDo & { day: number | null })[];
}

export interface SettledStay {
  cityCode: string;
  cityName: string;
  name: string;
  why: string;
  vibes: AreaVibe[];
  lat: number | null;
  lon: number | null;
  /** The Area's note. */
  note: string;
}

export interface SettledIdea {
  cityCode: string;
  title: string;
  why: string | null;
  tags: string[];
  /** The place on Google Maps, when map grounding found it. */
  url: string | null;
}

export interface Missed {
  mustDo: MustDo;
  why: "outside-dates" | "unknown-city";
}

/** The plan to write. */
export interface Settled {
  planner: PlannerKind;
  model: string | null;
  /** Why the rules planned instead of the AI planner; null when they didn't. */
  fellBack: { reason: FailReason; message: string } | null;
  summary: string;
  tips: string[];
  /** The current route while it has no stops, otherwise a new route beside it. */
  target: { use: string } | { create: string };
  stops: SettledStop[];
  /** Cities there was no room for in the dates. */
  dropped: { cityCode: string; cityName: string }[];
  /** Every must-do is in exactly one stop's mustDos or here. */
  missed: Missed[];
  /** City codes the planners named that Gadaboo doesn't know. */
  unknown: string[];
  stays: SettledStay[];
  ideas: SettledIdea[];
  /** The budget to save onto the trip (the quiz's), when the trip had none. */
  patchBudget: number | null;
  budgetPerPerson: number | null;
  travellers: number;
  hasHome: boolean;
}

/** The name a new route from setup gets. */
export const SETUP_ROUTE_NAME = "Gadaboo's plan";
/** fellBack's message when the AI planner named no city Gadaboo knows. */
export const EMPTY_PLAN_MESSAGE =
  "The planner didn't name any city Gadaboo knows";

export const MAX_STAYS_PER_CITY = 2;
export const MAX_IDEAS_PER_CITY = 5;
export const MAX_IDEAS = 40;
/** A pin further than this from its city is a mistake. */
const PIN_KM = 60;
const MAX_VIBES = 4;
const MAX_TAGS = 4;

/** What the shell does next, from the trip and the planners' answers so far. */
export function nextStep(
  brief: Brief,
  attempts: readonly Attempt[],
  places: Places,
): Next {
  for (const code of namedCodes(brief, attempts)) {
    if (!places.has(code))
      throw new Error(`Trip setup: city ${code} wasn't looked up`);
  }
  const last = attempts.at(-1);
  if (!last)
    return { kind: "ask", planner: brief.hasModel ? "gemini" : "rules" };
  if ("failed" in last) {
    if (last.failed === "aborted") return { kind: "stop", error: last.message };
    return { kind: "ask", planner: "rules" };
  }
  if (last.planner === "gemini") {
    const picked =
      brief.picked.cityCodes.length > 0 || brief.picked.countries.length > 0;
    if (picked && !last.plan.cities.some((c) => places.get(c.cityCode)))
      return { kind: "ask", planner: "rules" };
    return {
      kind: "settled",
      plan: settle(brief, attempts, places, last, null, []),
    };
  }
  // The rules planned: on their own, after the AI planner failed, or after it named no city Gadaboo knows.
  const before = attempts
    .slice(0, -1)
    .filter((a) => a.planner === "gemini")
    .at(-1);
  if (!before)
    return {
      kind: "settled",
      plan: settle(brief, attempts, places, last, null, []),
    };
  if ("failed" in before)
    return {
      kind: "settled",
      plan: settle(
        brief,
        attempts,
        places,
        last,
        { reason: before.failed, message: before.message },
        [],
      ),
    };
  return {
    kind: "settled",
    plan: settle(
      brief,
      attempts,
      places,
      last,
      { reason: "empty", message: EMPTY_PLAN_MESSAGE },
      [before.plan],
    ),
  };
}

function namedCodes(brief: Brief, attempts: readonly Attempt[]): Set<string> {
  const codes = new Set(brief.mustDos.map((m) => m.cityCode));
  for (const a of attempts) {
    if ("failed" in a) continue;
    for (const x of [...a.plan.cities, ...a.plan.stays, ...a.plan.ideas])
      codes.add(x.cityCode);
  }
  return codes;
}

function settle(
  brief: Brief,
  attempts: readonly Attempt[],
  places: Places,
  chosen: Extract<Attempt, { plan: Plan }>,
  fellBack: Settled["fellBack"],
  /** Plans whose stays and ideas are kept, before the chosen plan's (the AI planner's when the rules took over). */
  earlier: Plan[],
): Settled {
  const place = (code: string): Place | null => {
    if (!places.has(code))
      throw new Error(`Trip setup: city ${code} wasn't looked up`);
    return places.get(code) ?? null;
  };
  const plan = chosen.plan;

  // Must-dos in cities Gadaboo doesn't know can't be placed: they're missed, not lost.
  const knownMustDos = brief.mustDos.filter((m) => place(m.cityCode));
  const cities = plan.cities.filter((c) => place(c.cityCode));
  const fit = fitRoute({
    startDate: brief.startDate,
    latestReturn: brief.latestReturn,
    mustDos: knownMustDos,
    mustDoPlaces: Object.fromEntries(
      knownMustDos.map((m) => [m.cityCode, latLon(place(m.cityCode)!)]),
    ),
    cities: cities.map((c) => ({
      cityCode: c.cityCode,
      ...latLon(place(c.cityCode)!),
      nights: c.nights ?? null,
    })),
    pace: brief.pace,
    home: brief.home ? latLon(brief.home) : null,
    shape: brief.shape,
  });

  let arrive = brief.startDate;
  const stops: SettledStop[] = fit.stops.map((s) => {
    const city = place(s.cityCode)!;
    const here = arrive;
    arrive = addDays(arrive, s.nights);
    return {
      cityCode: s.cityCode,
      cityName: city.name,
      countryIso: city.countryIso,
      nights: s.nights,
      arrive: here,
      why:
        cities.find((c) => c.cityCode === s.cityCode)?.why ??
        (s.mustDos.length
          ? `For ${listOf(s.mustDos.map((m) => m.title))}.`
          : null),
      mustDos: s.mustDos.map((m) => ({
        ...m,
        day: mustDoDay(here, s.nights, m.from),
      })),
    };
  });

  const placed = new Set<MustDo>(fit.stops.flatMap((s) => s.mustDos));
  const missed: Missed[] = brief.mustDos.flatMap((m): Missed[] => {
    if (!place(m.cityCode)) return [{ mustDo: m, why: "unknown-city" }];
    // Anything the fit didn't place is outside the dates (fitRoute lists those in `missed`).
    return placed.has(m) ? [] : [{ mustDo: m, why: "outside-dates" }];
  });

  const unknown = [
    ...new Set(
      attempts
        .flatMap((a) =>
          "failed" in a ? [] : a.plan.cities.map((c) => c.cityCode),
        )
        .filter((code) => !place(code)),
    ),
  ];

  const onRoute = new Set(stops.map((s) => s.cityCode));
  const sources = [...earlier, plan];
  const stays = cleanStays(
    sources.flatMap((p) => p.stays),
    onRoute,
    place,
    brief.knownAreas,
  );
  const ideas = cleanIdeas(
    sources.flatMap((p) => p.ideas),
    onRoute,
  );

  return {
    planner: chosen.planner,
    model: chosen.planner === "gemini" ? chosen.model : null,
    fellBack,
    summary: plan.summary,
    tips: [...plan.tips],
    target:
      brief.currentRoute && brief.currentRoute.stops === 0
        ? { use: brief.currentRoute.id }
        : { create: SETUP_ROUTE_NAME },
    stops,
    dropped: fit.dropped.map((code) => ({
      cityCode: code,
      cityName: place(code)?.name ?? code,
    })),
    missed,
    unknown,
    stays,
    ideas,
    patchBudget:
      brief.budgetPerPerson != null && !brief.tripHasBudget
        ? brief.budgetPerPerson
        : null,
    budgetPerPerson: brief.budgetPerPerson,
    travellers: brief.travellers,
    hasHome: brief.home != null,
  };
}

const latLon = (p: { lat: number; lon: number }) => ({
  lat: p.lat,
  lon: p.lon,
});

// --- stays ----------------------------------------------------------------------------------------------------------

const areaFields = createAreaBody.omit({ tripId: true });

/** Words planners use for the kinds of neighbourhood Gadaboo knows (AREA_VIBES). */
const VIBE_SYNONYMS: Record<string, AreaVibe> = {
  beaches: "beach",
  seaside: "beach",
  coast: "beach",
  coastal: "beach",
  waterfront: "beach",
  surf: "beach",
  market: "food",
  markets: "food",
  foodie: "food",
  dining: "food",
  restaurants: "food",
  "street food": "food",
  eating: "food",
  cafes: "food",
  bars: "nightlife",
  party: "nightlife",
  clubs: "nightlife",
  clubbing: "nightlife",
  "night life": "nightlife",
  calm: "quiet",
  peaceful: "quiet",
  residential: "quiet",
  relaxed: "quiet",
  relaxing: "quiet",
  tranquil: "quiet",
  downtown: "central",
  centre: "central",
  center: "central",
  "city centre": "central",
  "city center": "central",
  walkable: "central",
  station: "transit",
  transport: "transit",
  metro: "transit",
  subway: "transit",
  train: "transit",
  trains: "transit",
  connected: "transit",
  history: "culture",
  historic: "culture",
  heritage: "culture",
  traditional: "culture",
  cultural: "culture",
  art: "culture",
  arts: "culture",
  museums: "culture",
  temples: "culture",
  cheap: "budget",
  affordable: "budget",
  value: "budget",
  backpacker: "budget",
  "budget friendly": "budget",
};

/** A planner's free vibe words as AREA_VIBES: known words and their synonyms kept, the rest dropped. */
export function cleanVibes(vibes: readonly string[]): AreaVibe[] {
  const out = new Set<AreaVibe>();
  for (const v of vibes) {
    const word = v
      .toLowerCase()
      .replace(/[^a-z]+/g, " ")
      .trim();
    const vibe = (AREA_VIBES as readonly string[]).includes(word)
      ? (word as AreaVibe)
      : VIBE_SYNONYMS[word];
    if (vibe) out.add(vibe);
  }
  return [...out].slice(0, MAX_VIBES);
}

const near = (
  city: Place,
  lat: number | null | undefined,
  lon: number | null | undefined,
) =>
  lat != null && lon != null && distanceKm(city, { lat, lon }) < PIN_KM
    ? { lat, lon }
    : null;

function cleanStays(
  stays: Plan["stays"],
  onRoute: ReadonlySet<string>,
  place: (code: string) => Place | null,
  knownAreas: Brief["knownAreas"],
): SettledStay[] {
  const out: SettledStay[] = [];
  for (const s of stays) {
    const city = place(s.cityCode);
    if (!city || !onRoute.has(s.cityCode)) continue;
    if (
      out.filter((x) => x.cityCode === s.cityCode).length >= MAX_STAYS_PER_CITY
    )
      continue;
    const name = s.name.trim().slice(0, 80).trim();
    if (
      !name ||
      out.some(
        (x) =>
          x.cityCode === s.cityCode &&
          x.name.toLowerCase() === name.toLowerCase(),
      )
    )
      continue;
    const known = knownAreas(s.cityCode).find(
      (a) => a.name.toLowerCase() === name.toLowerCase(),
    );
    // A pin far from the city is a mistake: Gadaboo's own pin for the area, or none rather than mislead.
    const pin = near(city, s.lat, s.lon) ?? near(city, known?.lat, known?.lon);
    const stay: SettledStay = {
      cityCode: s.cityCode,
      cityName: city.name,
      name,
      why: s.why,
      vibes: cleanVibes(s.vibes),
      lat: pin?.lat ?? null,
      lon: pin?.lon ?? null,
      note: `Suggested by trip setup: ${s.why}`.slice(0, 500),
    };
    const checked = areaFields.safeParse(stay);
    if (checked.success) out.push(stay);
  }
  return out;
}

// --- ideas ----------------------------------------------------------------------------------------------------------

const activityFields = createActivityBody.omit({ tripId: true });

/** Tags an idea may carry: the same rules as a hand-made one (letters, numbers, spaces, dashes; 24 characters). */
const cleanTag = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .slice(0, 24)
    .trim();

function cleanIdeas(
  ideas: Plan["ideas"],
  onRoute: ReadonlySet<string>,
): SettledIdea[] {
  const out: SettledIdea[] = [];
  const perCity = new Map<string, number>();
  for (const idea of ideas) {
    if (out.length >= MAX_IDEAS) break;
    if (
      !onRoute.has(idea.cityCode) ||
      (perCity.get(idea.cityCode) ?? 0) >= MAX_IDEAS_PER_CITY
    )
      continue;
    const title = idea.title.trim().slice(0, 120).trim();
    if (!title) continue;
    const tags = [
      ...new Set([
        "suggested",
        ...idea.tags
          .map(cleanTag)
          .filter((t) => /^[a-z0-9][a-z0-9 -]*$/.test(t)),
      ]),
    ].slice(0, MAX_TAGS);
    const url =
      idea.mapsUrl && activityFields.shape.url.safeParse(idea.mapsUrl).success
        ? idea.mapsUrl.trim()
        : null;
    const clean: SettledIdea = {
      cityCode: idea.cityCode,
      title,
      why: idea.why ?? null,
      tags,
      url,
    };
    if (
      !activityFields.safeParse({ cityCode: clean.cityCode, title, tags, url })
        .success
    )
      continue;
    perCity.set(idea.cityCode, (perCity.get(idea.cityCode) ?? 0) + 1);
    out.push(clean);
  }
  return out;
}

// --- the result -----------------------------------------------------------------------------------------------------

/** What was written for a settled plan: ids in the same order as its stops, stays and ideas. */
export interface Written {
  routeId: string;
  stopIds: readonly string[];
  areaIds: readonly string[];
  activityIds: readonly string[];
}

/** What the shell worked out from the written route. */
export interface Derived {
  flights: SetupFlight[];
  /** The route's cost estimate, unrounded; null when there is none. */
  estimate: {
    perPerson: number;
    low: number;
    high: number;
    group: number;
  } | null;
  /** When the result was made (ISO). */
  createdAt: string;
}

const cad = (n: number) => `$${n.toLocaleString("en-CA")}`;

/** "1 idea", "3 ideas". */
export const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** Settled stops as the result (and a draft) show them, with the ids they were written with, in the same order. */
export function setupStops(stops: readonly SettledStop[], stopIds: readonly string[]): SetupStop[] {
  return stops.map((s, i) => ({
    stopId: at(stopIds, i, "stop"),
    cityCode: s.cityCode,
    cityName: s.cityName,
    countryIso: s.countryIso,
    nights: s.nights,
    arrive: s.arrive,
    why: s.why,
    mustDos: s.mustDos.map((m) => m.title),
  }));
}

/** The run's result and the progress steps' last words, once the settled plan is written and priced. */
export function report(
  settled: Settled,
  written: Written,
  derived: Derived,
): { result: TripSetupResult; steps: StepEvent[] } {
  const { estimate, flights } = derived;
  const budget = settled.budgetPerPerson;
  const perPerson = Math.round(estimate?.perPerson ?? 0);
  const overBy =
    budget != null && perPerson > budget ? perPerson - budget : null;

  const tips = [...settled.tips];
  if (overBy)
    tips.unshift(
      `The estimate is about ${cad(overBy)} per person over the budget. The cost panel on the route shows where it goes and ways back under.`,
    );

  const result: TripSetupResult = {
    planner: settled.planner,
    model: settled.model,
    fellBack: settled.fellBack?.message ?? null,
    summary: settled.summary,
    routeId: written.routeId,
    stops: setupStops(settled.stops, written.stopIds),
    dropped: settled.dropped,
    missed: settled.missed.map((m) => m.mustDo.title),
    missedMustDos: settled.missed.map((m) => ({ title: m.mustDo.title, why: m.why })),
    stays: settled.stays.map((s, i) => ({
      areaId: at(written.areaIds, i, "stay"),
      cityCode: s.cityCode,
      cityName: s.cityName,
      name: s.name,
      why: s.why,
      vibes: s.vibes,
    })),
    ideas: settled.ideas.map((x, i) => ({
      activityId: at(written.activityIds, i, "idea"),
      cityCode: x.cityCode,
      title: x.title,
      why: x.why,
    })),
    flights,
    estimate: {
      perPerson,
      low: Math.round(estimate?.low ?? 0),
      high: Math.round(estimate?.high ?? 0),
      group: Math.round(estimate?.group ?? 0),
      travellers: settled.travellers,
      budgetPerPerson: budget,
      overBy,
    },
    tips: tips.slice(0, 8),
    createdAt: derived.createdAt,
  };

  const cabin = flights[0]?.cabin ?? "";
  const steps: StepEvent[] = [
    {
      key: "route",
      status: "done",
      detail: settled.stops.length
        ? `${settled.stops.length} stops: ${listOf(settled.stops.map((s) => s.cityName))}`
        : "No cities to start from yet",
    },
    settled.stays.length
      ? {
          key: "stays",
          status: "done",
          detail: `${settled.stays.length} neighbourhoods to vote on`,
        }
      : {
          key: "stays",
          status: "skipped",
          detail: "None known yet for these cities",
        },
    {
      key: "ideas",
      status: "done",
      detail: settled.ideas.length
        ? `${plural(settled.ideas.length, "idea", "ideas")} to swipe on`
        : "Ideas are on their way to Gadaboo Taste",
    },
    flights.length
      ? {
          key: "flights",
          status: "done",
          detail: `${plural(flights.length, "flight", "flights")} in ${cabin.toLowerCase()}`,
        }
      : {
          key: "flights",
          status: "skipped",
          detail: settled.hasHome
            ? "No flights on this route"
            : "Add where you fly from to estimate flights",
        },
    {
      key: "budget",
      status: "done",
      detail:
        budget == null
          ? `About ${cad(perPerson)} per person`
          : overBy
            ? `About ${cad(overBy)} over your budget per person`
            : `Inside your budget, about ${cad(perPerson)} per person`,
    },
  ];
  return { result, steps };
}

function at(ids: readonly string[], i: number, what: string): string {
  const id = ids[i];
  if (id === undefined)
    throw new Error(`Trip setup: no id written for ${what} ${i + 1}`);
  return id;
}
