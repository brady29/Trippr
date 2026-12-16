import type { ExtractedItem } from "./reader";

/** One of the person's trips, as the matcher sees it. */
export interface TripCandidate {
  id: string;
  name: string;
  /** First day, YYYY-MM-DD. */
  start: string;
  /** Last day (the current route's last departure, else the start). */
  end: string;
  /** City codes on the current route. */
  cities: string[];
}

export interface TripMatch {
  tripId: string | null;
  /** Why no trip was picked, for the person; null when one was. */
  note: string | null;
}

/** Days either side of a trip that still count as part of it: the flight out, the hotel by the airport. */
const SLACK_DAYS = 2;

const dayNumber = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}/;

/** A trip name as a "+tag" compares it: lower case letters and digits only. */
export const tagOf = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

/** The dates and cities a message's items mention. */
export function factsOf(items: ExtractedItem[]): { dates: string[]; cities: string[] } {
  const dates: string[] = [];
  const cities: string[] = [];
  const date = (v: string | null | undefined) => {
    if (v && ISO.test(v)) dates.push(v.slice(0, 10));
  };
  const city = (v: string | null | undefined) => {
    if (v && /^[A-Za-z]{3}$/.test(v.trim())) cities.push(v.trim().toUpperCase());
  };
  for (const item of items) {
    if (item.leg) {
      date(item.leg.departAt);
      date(item.leg.arriveAt);
      city(item.leg.fromCityCode);
      city(item.leg.toCityCode);
    }
    if (item.stay) {
      date(item.stay.checkIn);
      date(item.stay.checkOut);
      city(item.stay.cityCode);
    }
    if (item.activity) city(item.activity.cityCode);
    if (item.expense) date(item.expense.date);
  }
  return { dates, cities };
}

const listNames = (trips: TripCandidate[]) => {
  const names = trips.map((t) => t.name);
  return names.length <= 2 ? names.join(" or ") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
};

/**
 * Which of the person's trips a message is for.
 *
 * 1. A "+tag" naming one trip (brady+japan@…) picks it.
 * 2. Otherwise each trip scores 2 for every date in the message that falls within it (give or take two days) and 1
 *    for every city on its route. The one highest scorer wins; a tie is asked about.
 * 3. A message with no dates or cities that any trip knows (a TikTok link, a note) goes to the one trip that isn't over
 *    yet, if there is just one.
 *
 * Anything else waits for the person to pick, with a note saying why.
 */
export function matchTrip(trips: TripCandidate[], items: ExtractedItem[], tag: string | null, today: string): TripMatch {
  if (!trips.length) return { tripId: null, note: "You aren't on a trip you can add to yet. Make one, then pick it here." };

  if (tag) {
    const wanted = tagOf(tag);
    const named = trips.filter((t) => t.id.toLowerCase() === tag.toLowerCase() || (wanted && tagOf(t.name).startsWith(wanted)));
    if (named.length === 1) return { tripId: named[0]!.id, note: null };
  }

  const { dates, cities } = factsOf(items);
  const scored = trips
    .map((t) => {
      const lo = dayNumber(t.start) - SLACK_DAYS;
      const hi = dayNumber(t.end) + SLACK_DAYS;
      const onRoute = new Set(t.cities);
      const dateHits = dates.filter((d) => dayNumber(d) >= lo && dayNumber(d) <= hi).length;
      const cityHits = cities.filter((c) => onRoute.has(c)).length;
      return { trip: t, dateHits, score: dateHits * 2 + cityHits };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0]!;
  if (best.score > 0) {
    const tied = scored.filter((s) => s.score === best.score);
    // Dates that fall in no trip at all: a booking for a trip that isn't in Gadaboo yet. Don't guess from cities alone.
    if (dates.length && best.dateHits === 0) {
      return { tripId: null, note: "The dates in it aren't on any of your trips. Pick the trip it's for." };
    }
    if (tied.length === 1) return { tripId: best.trip.id, note: null };
    return { tripId: null, note: `It could be ${listNames(tied.map((s) => s.trip))}. Pick the trip it's for.` };
  }

  if (dates.length) return { tripId: null, note: "The dates in it aren't on any of your trips. Pick the trip it's for." };
  const notOver = trips.filter((t) => t.end >= today);
  if (notOver.length === 1) return { tripId: notOver[0]!.id, note: null };
  return {
    tripId: null,
    note: notOver.length
      ? `It could be ${listNames(notOver)}. Pick the trip it's for.`
      : "All your trips are over. Pick the trip it's for.",
  };
}
