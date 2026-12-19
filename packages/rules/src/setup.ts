import { addDays, daysBetween } from "./dates";
import { draftDay, draftRoute, isDayTrip, type MustDo } from "./draft";
import type { LatLon } from "./places";
import type { TripShape } from "./shape";
import { distanceKm } from "./travel";

/**
 * Trip setup: the answers to the new-trip quiz, and turning "these cities, at this pace, between these dates,
 * around these must-dos" into a first route. The planner (Gemini on Vertex AI, or the rules planner) chooses the
 * cities and how long each deserves; the date arithmetic is here, so every must-do lands on its day whoever chose.
 */

export const INTERESTS = [
  "food",
  "culture",
  "history",
  "nature",
  "beaches",
  "nightlife",
  "adventure",
  "shopping",
  "art",
  "relaxing",
  "sport",
  "photography",
] as const;
export type Interest = (typeof INTERESTS)[number];

export const INTEREST_LABEL: Record<Interest, string> = {
  food: "Food",
  culture: "Culture",
  history: "History",
  nature: "Nature and hikes",
  beaches: "Beaches",
  nightlife: "Nightlife",
  adventure: "Adventure",
  shopping: "Shopping",
  art: "Art and design",
  relaxing: "Taking it easy",
  sport: "Sport",
  photography: "Photo spots",
};

export type TripPace = "relaxed" | "balanced" | "packed";
export const PACES: readonly TripPace[] = ["relaxed", "balanced", "packed"];
/** Nights in a city when nobody said otherwise. */
export const PACE_NIGHTS: Record<TripPace, number> = { relaxed: 4, balanced: 3, packed: 2 };
export const PACE_LABEL: Record<TripPace, { title: string; detail: string }> = {
  relaxed: { title: "Slow", detail: "About 4 nights a city: fewer places, more time in each" },
  balanced: { title: "Balanced", detail: "About 3 nights a city" },
  packed: { title: "Packed", detail: "About 2 nights a city: see as much as you can" },
};

/** Set: the group named an amount. Flexible: money isn't the main concern. Unknown: they haven't decided. */
export type BudgetMode = "set" | "flexible" | "unknown";

export interface QuizBudget {
  mode: BudgetMode;
  /** CAD, when mode is "set". */
  amountCad?: number | null;
  /** Whether the amount is for each person or the whole group. */
  per?: "person" | "group";
}

/** The budget per person in CAD the quiz implies, or null when the group didn't set one. */
export function budgetPerPerson(budget: QuizBudget | null | undefined, travellers: number): number | null {
  if (!budget || budget.mode !== "set" || budget.amountCad == null || !(budget.amountCad > 0)) return null;
  const people = Math.max(1, Math.round(travellers || 1));
  const each = budget.per === "group" ? budget.amountCad / people : budget.amountCad;
  return Math.round(each);
}

export interface WishCity extends LatLon {
  cityCode: string;
  /** Nights the planner thinks the city deserves; the pace decides when unset. */
  nights?: number | null;
}

export interface FitInput {
  startDate: string;
  latestReturn?: string | null;
  mustDos?: readonly MustDo[];
  /** Where must-do cities are, for placing other cities near them. */
  mustDoPlaces?: Readonly<Record<string, LatLon>>;
  /** Cities to visit, in the order the planner likes them. Must-do cities may be listed too. */
  cities: readonly WishCity[];
  pace?: TripPace;
  home?: LatLon | null;
  /**
   * The kind of trip. A day trip is fitted as a day out whatever its dates; a stay keeps one place unless must-dos
   * name more. Unset, a trip home the day it starts is a day trip and anything else a tour.
   */
  shape?: TripShape | null;
}

export interface FittedStop {
  cityCode: string;
  nights: number;
  mustDos: MustDo[];
}

export interface Fit {
  stops: FittedStop[];
  returnDate: string;
  /** Must-dos that are outside the dates. */
  missed: MustDo[];
  /** Cities there was no room for. */
  dropped: string[];
}

const MAX_NIGHTS = 21;
const clampNights = (n: number) => Math.min(MAX_NIGHTS, Math.max(1, Math.round(n)));

/** Shares `total` out in whole nights in proportion to `weights`, each at least `min` while it lasts. */
export function shareNights(total: number, weights: readonly number[], min = 1): number[] {
  if (!weights.length) return [];
  const t = Math.max(0, Math.floor(total));
  const sum = weights.reduce((a, b) => a + Math.max(0.01, b), 0);
  const raw = weights.map((w) => (Math.max(0.01, w) / sum) * t);
  const out = raw.map((r) => Math.floor(r));
  // Largest remainders get the nights left over.
  let left = t - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k]!.i]!++;
  // Lift anything under the minimum by taking from the biggest.
  for (let i = 0; i < out.length; i++) {
    while (out[i]! < min) {
      let big = -1;
      for (let j = 0; j < out.length; j++) if (j !== i && out[j]! > min && (big < 0 || out[j]! > out[big]!)) big = j;
      if (big < 0) break;
      out[big]!--;
      out[i]!++;
    }
  }
  return out;
}

/** The cities in a sensible order: each next one the nearest to the last, starting from home (or the first). */
export function orderByNearest<T extends LatLon>(cities: readonly T[], from?: LatLon | null): T[] {
  const left = [...cities];
  const out: T[] = [];
  let at: LatLon | null = from ?? null;
  while (left.length) {
    let best = 0;
    if (at) {
      let bestKm = Infinity;
      left.forEach((c, i) => {
        const km = distanceKm(at!, c);
        if (km < bestKm) {
          bestKm = km;
          best = i;
        }
      });
    }
    const [next] = left.splice(best, 1);
    out.push(next!);
    at = next!;
  }
  return out;
}

/** The furthest from home, in a straight line, that a day trip goes to a place no must-do names: about 3 h each way. */
export const DAY_TRIP_MAX_KM = 250;

/**
 * A day trip: the must-do places that day first, then the planner's nearest home first, each a 0-night stop. With
 * home known, the planner's places too far to go and come back in a day are dropped.
 */
function fitDay(day: string, mustDos: readonly MustDo[], free: readonly WishCity[], home: LatLon | null | undefined): Fit {
  const near = home ? orderByNearest(free.filter((c) => distanceKm(home, c) <= DAY_TRIP_MAX_KM), home) : free;
  const far = free.filter((c) => !near.includes(c)).map((c) => c.cityCode);
  const { stops, missed, dropped } = draftDay(day, mustDos, near.map((c) => c.cityCode));
  return { stops, returnDate: day, missed, dropped: [...dropped, ...far] };
}

/**
 * A first route from the planner's cities. Without must-dos the cities share the nights between the start and the
 * home-by date (or each gets its own nights when there is no home-by date). With must-dos, the route drafted around
 * them stays put and the other cities go in the free time before each must-do and after the last, wherever they
 * add the least travel; cities that don't fit are listed in `dropped`.
 */
export function fitRoute(input: FitInput): Fit {
  const pace = input.pace ?? "balanced";
  const want = (c: WishCity) => clampNights(c.nights ?? PACE_NIGHTS[pace]);
  const mustDos = input.mustDos ?? [];
  const mustCities = new Set(mustDos.map((m) => m.cityCode));
  const seen = new Set<string>();
  const wished = input.cities.filter((c) => {
    if (mustCities.has(c.cityCode) || seen.has(c.cityCode)) return false;
    seen.add(c.cityCode);
    return true;
  });
  const latest = input.latestReturn && input.latestReturn > input.startDate ? input.latestReturn : null;

  // Home the same day: a day out, with up to a few places and no nights anywhere.
  if (isDayTrip(input.startDate, input.latestReturn, input.shape)) return fitDay(input.startDate, mustDos, wished, input.home);

  // A stay is one place: the planner's first, unless must-dos already name where it is.
  const stay = input.shape === "stay";
  const free = stay ? (mustDos.length ? [] : wished.slice(0, 1)) : wished;
  const spare = wished.filter((c) => !free.includes(c)).map((c) => c.cityCode);
  const withSpare = (fit: Fit): Fit => (spare.length ? { ...fit, dropped: [...fit.dropped, ...spare] } : fit);

  if (!mustDos.length) {
    if (!free.length) return withSpare({ stops: [], returnDate: input.startDate, missed: [], dropped: [] });
    if (!latest) {
      const stops = free.map((c) => ({ cityCode: c.cityCode, nights: want(c), mustDos: [] }));
      return withSpare({ stops, returnDate: addDays(input.startDate, stops.reduce((n, s) => n + s.nights, 0)), missed: [], dropped: [] });
    }
    const total = daysBetween(input.startDate, latest);
    // Keep at least two nights a city where the dates allow; drop the last cities otherwise.
    const keep = Math.max(1, Math.min(free.length, Math.floor(total / 2) || 1));
    const kept = free.slice(0, keep);
    const nights = shareNights(total, kept.map(want), Math.min(2, Math.floor(total / kept.length)) || 1);
    const stops = kept.map((c, i) => ({ cityCode: c.cityCode, nights: nights[i]!, mustDos: [] })).filter((s) => s.nights > 0);
    return withSpare({ stops, returnDate: latest, missed: [], dropped: free.slice(keep).map((c) => c.cityCode) });
  }

  const draft = draftRoute(input.startDate, mustDos, latest, input.shape ?? "tour");
  const places = input.mustDoPlaces ?? {};
  const where = (code: string): LatLon | null => places[code] ?? input.cities.find((c) => c.cityCode === code) ?? null;

  // Arrival dates of the drafted stops.
  const arrivals: string[] = [];
  let cursor = input.startDate;
  for (const s of draft.stops) {
    arrivals.push(cursor);
    cursor = addDays(cursor, s.nights);
  }

  interface Slot {
    /** Stop index the slot comes before; draft.stops.length for after the last. */
    before: number;
    capacity: number;
    prev: LatLon | null;
    next: LatLon | null;
    cities: { city: WishCity; nights: number }[];
  }
  const slots: Slot[] = draft.stops.map((s, k) => {
    const first = s.mustDos.reduce((d, m) => (m.from < d ? m.from : d), s.mustDos[0]!.from);
    // Arrive the day before the first must-do: the free time before that can go to other cities.
    const capacity = Math.max(0, daysBetween(arrivals[k]!, first) - 1);
    return { before: k, capacity, prev: k === 0 ? (input.home ?? null) : where(draft.stops[k - 1]!.cityCode), next: where(s.cityCode), cities: [] };
  });
  const lastStop = draft.stops.at(-1);
  if (lastStop) {
    const lastTo = lastStop.mustDos.reduce((d, m) => (m.to > d ? m.to : d), lastStop.mustDos[0]!.to);
    const leaveAfter = addDays(lastTo, 1);
    const capacity = latest ? Math.max(0, daysBetween(leaveAfter, draft.returnDate)) : Infinity;
    slots.push({ before: draft.stops.length, capacity, prev: where(lastStop.cityCode), next: input.home ?? null, cities: [] });
  }

  // When the planner listed the must-do cities too, its order says which side of each must-do a city goes.
  const listed = input.cities.map((c) => c.cityCode);
  const hinted = draft.stops.every((s) => listed.includes(s.cityCode));
  const slotFromOrder = (code: string) => draft.stops.filter((s) => listed.indexOf(s.cityCode) < listed.indexOf(code)).length;

  const used = (slot: Slot) => slot.cities.reduce((n, c) => n + c.nights, 0);
  const dropped: string[] = [];
  for (const city of free) {
    const nights = want(city);
    const min = Math.min(2, nights);
    let best: Slot | null = null;
    const preferred = hinted ? slots[slotFromOrder(city.cityCode)] : undefined;
    if (preferred && preferred.capacity - used(preferred) >= min) best = preferred;
    else {
      // Wherever it adds the least travel: between the slot's last city so far and the must-do after it.
      let bestCost = Infinity;
      for (const slot of slots) {
        if (slot.capacity - used(slot) < min) continue;
        const a = slot.cities.at(-1)?.city ?? slot.prev;
        const b = slot.next;
        const cost = a && b ? distanceKm(a, city) + distanceKm(city, b) - distanceKm(a, b) : a ? distanceKm(a, city) : b ? distanceKm(city, b) : 0;
        if (cost < bestCost) {
          bestCost = cost;
          best = slot;
        }
      }
    }
    if (!best) {
      dropped.push(city.cityCode);
      continue;
    }
    best.cities.push({ city, nights: Math.min(nights, best.capacity - used(best)) });
  }

  // Free time left in a slot with cities in it goes to those cities, up to twice what they asked for.
  for (const slot of slots) {
    if (!slot.cities.length || !Number.isFinite(slot.capacity)) continue;
    let left = slot.capacity - slot.cities.reduce((n, c) => n + c.nights, 0);
    for (let round = 0; left > 0 && round < 50; round++) {
      let grew = false;
      for (const c of slot.cities) {
        if (left <= 0) break;
        if (c.nights < Math.min(MAX_NIGHTS, want(c.city) * 2)) {
          c.nights++;
          left--;
          grew = true;
        }
      }
      if (!grew) break;
    }
    // Without the planner's order, visit the slot's cities in a sensible order from where you come from.
    if (!hinted) {
      const ordered = orderByNearest(
        slot.cities.map((c) => ({ ...c.city, _n: c.nights })),
        slot.prev,
      );
      slot.cities = ordered.map((c) => ({ city: c, nights: c._n }));
    }
  }

  const stops: FittedStop[] = [];
  draft.stops.forEach((s, k) => {
    const slot = slots[k]!;
    const used = slot.cities.reduce((n, c) => n + c.nights, 0);
    for (const c of slot.cities) stops.push({ cityCode: c.city.cityCode, nights: c.nights, mustDos: [] });
    stops.push({ cityCode: s.cityCode, nights: s.nights - used, mustDos: s.mustDos });
  });
  const end = slots.at(-1);
  if (end && end.before === draft.stops.length && end.cities.length) {
    const used = end.cities.reduce((n, c) => n + c.nights, 0);
    const last = stops.at(-1)!;
    // With a home-by date the last must-do stop gives up the nights; without one the trip gets longer.
    if (Number.isFinite(end.capacity)) last.nights = Math.max(1, last.nights - used);
    else {
      const lastTo = last.mustDos.reduce((d, m) => (m.to > d ? m.to : d), last.mustDos[0]!.to);
      let arrive = input.startDate;
      for (const s of stops.slice(0, -1)) arrive = addDays(arrive, s.nights);
      last.nights = Math.max(1, daysBetween(arrive, addDays(lastTo, 1)));
    }
    for (const c of end.cities) stops.push({ cityCode: c.city.cityCode, nights: c.nights, mustDos: [] });
  }
  const returnDate = addDays(input.startDate, stops.reduce((n, s) => n + s.nights, 0));
  return withSpare({ stops: stops.filter((s) => s.nights > 0), returnDate, missed: draft.missed, dropped });
}
