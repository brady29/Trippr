import { CITY_STAY_FACTORS } from "./city-stay-levels";
import { PRICE_LEVELS, PRICE_LEVELS_YEAR } from "./price-levels";
import { quoteLeg, ticketTotal, type LegPlace, type LegTicket } from "./leg";
import { effectiveStopCosts, type StopCostSources } from "./stays";
import { homeTheWayItCame, type TripShape } from "./shape";
import type { ArriveMode } from "./types";

/**
 * A rough cost for the whole trip, per person in CAD: what is booked or entered, plus a modelled figure for
 * everything that is not yet (nights with no hotel, tickets with no price, food, getting around town, things to
 * do). The budget in budget.ts is the floor: only what is known. This is the guess on top of it.
 *
 * The model: a daily amount for each kind of spending at United States prices, at three comfort levels, scaled
 * by each country's price level (World Bank, price-levels.ts). The amounts were set so the totals land inside the
 * daily budgets that 2026 travel guides give for Japan, China, Vietnam and Bali at budget, mid-range and luxury
 * level. It is an estimate, shown with a range; a booked or entered price always replaces the model.
 */

export type StyleKey = "stay" | "food" | "activities" | "flight";

/**
 * How comfortable the group wants each kind of spending: stay, food and activities from 1 (cheapest) to 5, and the
 * cabin for flights from 1 (economy) to 4 (first).
 */
export interface BudgetStyle {
  stay: number;
  food: number;
  activities: number;
  /** Cabin class for flights the group hasn't priced yet: 1 economy, 2 premium economy, 3 business, 4 first. */
  flight: number;
}

export const STYLE_MIN = 1;
export const STYLE_MAX = 5;
/** The highest level of each slider: flights have four cabins, the rest five steps. */
export const STYLE_MAX_FOR: Record<StyleKey, number> = { stay: 5, food: 5, activities: 5, flight: 4 };
export const DEFAULT_BUDGET_STYLE: BudgetStyle = { stay: 3, food: 3, activities: 3, flight: 1 };

export const STYLE_LABELS: Record<StyleKey, readonly string[]> = {
  stay: ["Hostel dorms", "Simple private rooms", "Mid-range hotels", "Upscale hotels", "Luxury hotels"],
  food: ["Street food and markets", "Cheap local restaurants", "Sit-down meals", "Good restaurants daily", "Fine dining"],
  activities: ["Mostly free sights", "A few paid entries", "A paid activity most days", "Tours and shows", "Private guides"],
  flight: ["Economy", "Premium economy", "Business", "First"],
};

export type EstimateCategory = "stay" | "food" | "activities" | "local" | "travel";
export const ESTIMATE_CATEGORIES: readonly EstimateCategory[] = ["stay", "food", "activities", "local", "travel"];
export const ESTIMATE_LABEL: Record<EstimateCategory, string> = {
  stay: "Stays",
  food: "Food and drink",
  activities: "Activities",
  local: "Around town and extras",
  travel: "Flights and trains",
};

/**
 * CAD per person per day at United States prices, at levels 1, 3 and 5. A stay is one person's share of a room for
 * two. "local" is metro, taxis, a SIM card, laundry and the like; it follows the stay and food levels.
 */
const DAILY: Record<Exclude<EstimateCategory, "travel">, readonly [number, number, number]> = {
  stay: [60, 140, 430],
  food: [45, 90, 220],
  activities: [20, 50, 130],
  local: [25, 40, 80],
};

/** The World Bank publishes no figure for these; the value and why are stated here, and the estimate lists them. */
const ASSUMED_LEVELS: Readonly<Record<string, number>> = {
  // Taiwan: between South Korea (0.57) and China (0.47).
  TW: 0.52,
  // Cuba: no World Bank figure. Visitors pay in hard currency at state and private rates, about what Jamaica (0.60)
  // costs, well above the Dominican Republic (0.39). An assumption, not a source.
  CU: 0.6,
};
/** A country with no figure at all: about the middle of the world's countries. */
const FALLBACK_LEVEL = 0.45;

/** How far the modelled part can reasonably be off, each way. */
const RANGE_LOW = 0.8;
const RANGE_HIGH = 1.3;

const cents = (n: number) => Math.round(n * 100) / 100;
const clampLevel = (n: unknown, max = STYLE_MAX, fallback = 3): number => {
  const v = typeof n === "number" && Number.isFinite(n) ? n : fallback;
  return Math.min(max, Math.max(STYLE_MIN, v));
};

export function normalizeStyle(style?: Partial<BudgetStyle> | null): BudgetStyle {
  return {
    stay: clampLevel(style?.stay ?? DEFAULT_BUDGET_STYLE.stay),
    food: clampLevel(style?.food ?? DEFAULT_BUDGET_STYLE.food),
    activities: clampLevel(style?.activities ?? DEFAULT_BUDGET_STYLE.activities),
    flight: clampLevel(style?.flight ?? DEFAULT_BUDGET_STYLE.flight, STYLE_MAX_FOR.flight, 1),
  };
}

/** The daily amount at a level, moving by equal ratios between the three set points. */
function atLevel([low, mid, high]: readonly [number, number, number], level: number): number {
  const l = clampLevel(level);
  return l <= 3 ? low * (mid / low) ** ((l - 1) / 2) : mid * (high / mid) ** ((l - 3) / 2);
}

export function priceLevel(countryIso: string): { level: number; assumed: boolean } {
  const iso = countryIso.toUpperCase();
  const known = PRICE_LEVELS[iso];
  if (known != null) return { level: known, assumed: false };
  return { level: ASSUMED_LEVELS[iso] ?? FALLBACK_LEVEL, assumed: true };
}

/**
 * How a city's hotel prices compare with what its country's price level predicts: 1 where they match, or where
 * nothing is known about the city. Only stays are adjusted: a resort island's rooms cost more than the country's
 * average, its noodles not so much.
 */
export function cityStayFactor(cityCode?: string | null): number {
  return (cityCode && CITY_STAY_FACTORS[cityCode.toUpperCase()]?.factor) || 1;
}

/** One person's modelled spending for one day in a country, CAD. With a city, its stay is adjusted for that city. */
export function dailyEstimateCad(countryIso: string, style?: Partial<BudgetStyle> | null, cityCode?: string | null): Record<Exclude<EstimateCategory, "travel">, number> {
  const s = normalizeStyle(style);
  const { level } = priceLevel(countryIso);
  return {
    stay: cents(atLevel(DAILY.stay, s.stay) * level * cityStayFactor(cityCode)),
    food: cents(atLevel(DAILY.food, s.food) * level),
    activities: cents(atLevel(DAILY.activities, s.activities) * level),
    local: cents(atLevel(DAILY.local, (s.stay + s.food) / 2) * level),
  };
}

export interface EstimatePoint {
  lat: number;
  lon: number;
}

export interface EstimateStop extends EstimatePoint {
  id: string;
  nights: number;
  countryIso: string;
  /** The stop's city, so its stay can be adjusted where hotels there cost more or less than the country's average. */
  cityCode?: string | null;
  arriveMode: ArriveMode;
  /** A chosen or booked hotel, or a figure someone entered; null when there is none. */
  stayCadPerNight?: number | null;
  /** A figure someone entered for getting here; null when there is none. Tickets on the Legs beat it. */
  arriveCostCad?: number | null;
  /** The Legs into this stop: their tickets, Live fares and durations are Evidence for the Leg estimate. */
  legs?: readonly LegTicket[];
  planned?: { costCad?: number | null }[];
}

export interface EstimateOptions {
  travellers?: number | null;
  style?: Partial<BudgetStyle> | null;
  /** Where the trip starts and ends. Without it the flights from and to home are left out, and listed. */
  home?: EstimatePoint | null;
  /** A figure entered for getting home after the last stop. Tickets on the home Legs beat it. */
  homeCostCad?: number | null;
  /** The Legs home after the last stop. */
  homeLegs?: readonly LegTicket[];
  /**
   * What kind of trip. On a stay or a day trip the group goes home the way it came and drives its own car; on a tour
   * (the default) the way home is a flight unless tickets say otherwise.
   */
  shape?: TripShape | null;
}

export type EstimateAmounts = Record<EstimateCategory, number> & { total: number };

export interface EstimateStopResult {
  id: string;
  stay: number;
  food: number;
  activities: number;
  local: number;
  travel: number;
  /** The figure is booked or entered, not modelled. */
  stayKnown: boolean;
  travelKnown: boolean;
}

export interface TripEstimate {
  style: BudgetStyle;
  travellers: number;
  /** Per person, CAD: known amounts plus the model for the rest. */
  perPerson: EstimateAmounts;
  /** The part of each that is booked or entered. */
  known: EstimateAmounts;
  /** A range for the per-person total: only the modelled part moves. */
  low: number;
  high: number;
  group: { total: number; low: number; high: number };
  stops: EstimateStopResult[];
  /** Getting home after the last stop; counted in perPerson.travel. */
  homeTravel: number;
  homeTravelKnown: boolean;
  /** Left out because the home city's position isn't known. */
  notIncluded: ("from_home" | "to_home")[];
  /** Countries whose price level is an assumption, not a World Bank figure. */
  assumedCountries: string[];
  /** Cities whose modelled stay was adjusted for the city (codes, in route order): hotels there cost more or less than the country's average. */
  stayAdjustedCities: string[];
  priceLevelsYear: number;
}

/** A Leg's mode as a Stop's arrive mode. */
const ARRIVE_FOR_LEG: Record<string, ArriveMode> = { flight: "flight", hsr: "hsr", train: "train", maglev: "train", road: "road", boat: "boat" };

const zero = (): EstimateAmounts => ({ stay: 0, food: 0, activities: 0, local: 0, travel: 0, total: 0 });

/**
 * One journey's per-person cost: the Leg estimate for the mode, with the Legs and the entered figure as Evidence.
 * Without a place to leave from (or arrive at), only tickets or an entered figure count; null when there is neither.
 */
function journey(
  from: LegPlace | null,
  to: LegPlace | null,
  mode: ArriveMode,
  evidence: { legs?: readonly LegTicket[]; enteredCad?: number | null },
  ctx: { travellers: number; cabin: number },
): { cad: number; known: boolean } | null {
  if (from && to) {
    const option = quoteLeg(from, to, { ...ctx, evidence: { ...evidence, mode } }).as(mode);
    return { cad: option.perPersonCad, known: option.cost.known };
  }
  const tickets = ticketTotal(evidence.legs);
  if (tickets) return { cad: tickets.cad, known: true };
  if (evidence.enteredCad != null) return { cad: evidence.enteredCad, known: true };
  return null;
}

export function estimateTrip(stops: readonly EstimateStop[], options: EstimateOptions = {}): TripEstimate {
  const style = normalizeStyle(options.style);
  const travellers = Number.isInteger(options.travellers) && (options.travellers as number) > 0 ? (options.travellers as number) : 1;
  const sum = zero();
  const known = zero();
  const notIncluded: TripEstimate["notIncluded"] = [];
  const assumed = new Set<string>();
  const adjusted: string[] = [];
  const results: EstimateStopResult[] = [];
  const leg = { travellers, cabin: style.flight };
  const place = (s: EstimateStop): LegPlace => ({ lat: s.lat, lon: s.lon, countryIso: s.countryIso, code: s.cityCode });

  const shape = options.shape ?? "tour";
  const local = shape !== "tour";
  const ownCar = { ...leg, ownCar: local };
  // A trip with no nights at all is still a day out: its stops share one day of food, getting around and things to do.
  const dayOut = stops.length > 0 && stops.every((s) => s.nights <= 0);

  stops.forEach((stop, i) => {
    const nights = Math.max(0, stop.nights);
    const days = dayOut ? 1 / stops.length : nights;
    const daily = dailyEstimateCad(stop.countryIso, style, stop.cityCode);
    if (priceLevel(stop.countryIso).assumed) assumed.add(stop.countryIso.toUpperCase());

    const stayKnown = stop.stayCadPerNight != null;
    if (!stayKnown && nights > 0 && stop.cityCode && cityStayFactor(stop.cityCode) !== 1 && !adjusted.includes(stop.cityCode.toUpperCase())) adjusted.push(stop.cityCode.toUpperCase());
    const stay = (stayKnown ? (stop.stayCadPerNight as number) : daily.stay) * nights;

    // What is planned is the least the group will spend on activities there.
    const planned = (stop.planned ?? []).reduce((n, a) => n + (a.costCad ?? 0), 0);
    const activities = Math.max(planned, daily.activities * days);

    const from = i === 0 ? (options.home ?? null) : place(stops[i - 1]!);
    const arrival = journey(from, place(stop), stop.arriveMode, { legs: stop.legs, enteredCad: stop.arriveCostCad }, i === 0 ? ownCar : leg);
    if (!arrival) notIncluded.push("from_home");
    const travel = arrival?.cad ?? 0;
    const travelKnown = arrival?.known ?? false;

    const r: EstimateStopResult = {
      id: stop.id,
      stay: cents(stay),
      food: cents(daily.food * days),
      activities: cents(activities),
      local: cents(daily.local * days),
      travel: cents(travel),
      stayKnown,
      travelKnown,
    };
    results.push(r);
    sum.stay += r.stay;
    sum.food += r.food;
    sum.activities += r.activities;
    sum.local += r.local;
    sum.travel += r.travel;
    if (stayKnown) known.stay += r.stay;
    if (travelKnown) known.travel += r.travel;
    known.activities += Math.min(planned, r.activities);
  });

  // The way home: what the tickets say; else, on a stay or a day trip, the way the group came; else a flight.
  const last = stops[stops.length - 1];
  const homeLegs = options.homeLegs ?? [];
  const sameWay = homeTheWayItCame(shape, stops.length);
  const fallbackHome: ArriveMode = sameWay ? (stops[0]?.arriveMode ?? "flight") : "flight";
  const homeMode: ArriveMode = homeLegs.length
    ? homeLegs.some((l) => l.mode === "flight")
      ? "flight"
      : (ARRIVE_FOR_LEG[homeLegs[0]!.mode ?? ""] ?? fallbackHome)
    : fallbackHome;
  const home = last ? journey(place(last), options.home ?? null, homeMode, { legs: homeLegs, enteredCad: options.homeCostCad }, sameWay ? ownCar : leg) : null;
  if (last && !home) notIncluded.push("to_home");
  const homeTravel = home?.cad ?? 0;
  const homeTravelKnown = home?.known ?? false;
  sum.travel += homeTravel;
  if (homeTravelKnown) known.travel += homeTravel;

  const finish = (a: EstimateAmounts): EstimateAmounts => {
    const out = { stay: cents(a.stay), food: cents(a.food), activities: cents(a.activities), local: cents(a.local), travel: cents(a.travel), total: 0 };
    out.total = cents(out.stay + out.food + out.activities + out.local + out.travel);
    return out;
  };
  const perPerson = finish(sum);
  const knownOut = finish(known);
  const modelled = perPerson.total - knownOut.total;
  const low = cents(knownOut.total + modelled * RANGE_LOW);
  const high = cents(knownOut.total + modelled * RANGE_HIGH);
  return {
    style,
    travellers,
    perPerson,
    known: knownOut,
    low,
    high,
    group: { total: cents(perPerson.total * travellers), low: cents(low * travellers), high: cents(high * travellers) },
    stops: results,
    homeTravel: cents(homeTravel),
    homeTravelKnown,
    notIncluded,
    assumedCountries: [...assumed].sort(),
    stayAdjustedCities: adjusted,
    priceLevelsYear: PRICE_LEVELS_YEAR,
  };
}

/** A hub or city as a route view carries it. */
interface ViewPlace extends EstimatePoint {
  cityCode?: string | null;
}

export interface EstimateViewStop extends StopCostSources {
  id: string;
  nights: number;
  arriveMode: ArriveMode;
  city: EstimatePoint & { code: string; countryIso: string };
  planned?: { costCad?: number | null }[];
  legs?: (LegTicket & { from?: ViewPlace | null })[];
}

export interface EstimateView {
  trip: {
    travellers?: number | null;
    styleStay?: number | null;
    styleFood?: number | null;
    styleActivities?: number | null;
    styleFlight?: number | null;
    /** Where the group flies from, when trip setup found the city. */
    homeLat?: number | null;
    homeLon?: number | null;
    /** A tour, a stay or a day trip. */
    shape?: TripShape | null;
  };
  stops: readonly EstimateViewStop[];
  homeLegs?: readonly (LegTicket & { to?: ViewPlace | null })[];
}

/** The style saved on a trip, with the middle level for anything not set. */
export const tripStyle = (trip: EstimateView["trip"]): BudgetStyle =>
  normalizeStyle({ stay: trip.styleStay ?? undefined, food: trip.styleFood ?? undefined, activities: trip.styleActivities ?? undefined, flight: trip.styleFlight ?? undefined });

/**
 * Where home is, read off the tickets: where the first ticket into the first stop leaves from, or where the last
 * ticket home lands; failing those, the home city chosen in trip setup. Null when none is known.
 */
export function homePoint(view: EstimateView): EstimatePoint | null {
  const first = view.stops[0];
  const out = first?.legs?.[0]?.from;
  if (first && out && out.cityCode !== first.city.code) return { lat: out.lat, lon: out.lon };
  const last = view.stops[view.stops.length - 1];
  const back = view.homeLegs?.[view.homeLegs.length - 1]?.to;
  if (last && back && back.cityCode !== last.city.code) return { lat: back.lat, lon: back.lon };
  const { homeLat, homeLon } = view.trip;
  if (homeLat != null && homeLon != null) return { lat: homeLat, lon: homeLon };
  return null;
}

/** The estimate for a route as the API serves it. `style` overrides the trip's saved one (the sliders, while dragging). */
export function estimateRoute(view: EstimateView, style?: Partial<BudgetStyle> | null, home?: EstimatePoint | null): TripEstimate {
  return estimateTrip(
    view.stops.map((s) => ({
      id: s.id,
      nights: s.nights,
      countryIso: s.city.countryIso,
      cityCode: s.city.code,
      lat: s.city.lat,
      lon: s.city.lon,
      arriveMode: s.arriveMode,
      stayCadPerNight: effectiveStopCosts(s).stayCadPerNight,
      // The Legs are Evidence: a ticket is Known money, a Live fare is only a better guess.
      arriveCostCad: s.arriveCostCad ?? null,
      legs: s.legs,
      planned: s.planned,
    })),
    {
      travellers: view.trip.travellers,
      style: style ?? tripStyle(view.trip),
      home: home ?? homePoint(view),
      homeLegs: view.homeLegs,
      shape: view.trip.shape ?? null,
    },
  );
}
