import { addDays, quoteLeg, type ArriveMode, type KnownLink, type LegEvidence, type LegFare, type PlaceFacts } from "@gadaboo/rules";
import type { StoredFare, StoredPlace, TravelRepository } from "../repositories/travel";

/** Two cities, by code, in the direction of travel. */
export interface LegPair {
  from: string;
  to: string;
}

/** A Live fare counts for departures this many days either side of the date being priced. */
const FARE_WINDOW_DAYS = 3;
/** A snapshot older than this is no longer a Live fare. */
const FARE_FRESH_DAYS = 7;

/** The Evidence for a pair of cities, by code, in the direction of travel: `{}` when nothing is known. */
export type EvidenceLookup = (from: string, to: string) => LegEvidence;

const pairKey = (from: string, to: string) => `${from.toUpperCase()}>${to.toUpperCase()}`;

/**
 * The Evidence Gadaboo holds for travelling between pairs of cities, for the Leg estimate: the stored Links (either
 * direction, one per mode, this direction first) and, when a date is given, the Live fare: the cheapest real (never
 * sample) fare between the cities' airports from the latest snapshot taken in the last week, for a departure within
 * three days of the date. Two queries for the Links and airports, one for the fares, whatever the number of pairs.
 * Returns a lookup that answers `{}` for a pair it holds nothing on.
 */
export async function loadLegEvidence(
  travel: TravelRepository,
  pairs: readonly LegPair[],
  options: { date?: string | null; today?: string } = {},
): Promise<EvidenceLookup> {
  const codes = [...new Set(pairs.flatMap((p) => [p.from.toUpperCase(), p.to.toUpperCase()]))];
  const byPair = new Map<string, LegEvidence>();
  if (!codes.length) return () => ({});
  const date = options.date ?? null;

  const [links, airportsOf] = await Promise.all([travel.links(codes), date ? travel.airports(codes) : Promise.resolve(new Map<string, string[]>())]);

  for (const { from, to } of pairs) {
    const key = pairKey(from, to);
    // This direction's Link first, then the other direction's, one per mode.
    const found: KnownLink[] = [];
    const ordered = [
      ...links.filter((l) => l.from === from.toUpperCase() && l.to === to.toUpperCase()),
      ...links.filter((l) => l.from === to.toUpperCase() && l.to === from.toUpperCase()),
    ];
    for (const { from: _from, to: _to, ...link } of ordered) {
      if (!found.some((x) => x.mode === link.mode)) found.push(link);
    }
    byPair.set(key, found.length ? { links: found } : {});
  }

  if (date) {
    const origins = [...new Set(pairs.flatMap((p) => airportsOf.get(p.from.toUpperCase()) ?? []))];
    const destinations = [...new Set(pairs.flatMap((p) => airportsOf.get(p.to.toUpperCase()) ?? []))];
    const today = options.today ?? new Date().toISOString().slice(0, 10);
    const fares = await travel.fares({
      origins,
      destinations,
      earliest: addDays(date, -FARE_WINDOW_DAYS),
      latest: addDays(date, FARE_WINDOW_DAYS),
      freshSince: addDays(today, -FARE_FRESH_DAYS),
    });
    const real = fares.filter((f) => !f.sample);
    for (const { from, to } of pairs) {
      const out = new Set(airportsOf.get(from.toUpperCase()) ?? []);
      const into = new Set(airportsOf.get(to.toUpperCase()) ?? []);
      // The latest snapshot for each airport pair and departure day, then the cheapest of those.
      const latest = new Map<string, StoredFare>();
      for (const f of real) {
        if (!out.has(f.origin) || !into.has(f.destination)) continue;
        const k = `${f.origin}-${f.destination}-${f.departDate}`;
        const seen = latest.get(k);
        if (!seen || f.snapshotDate > seen.snapshotDate) latest.set(k, f);
      }
      let fare: LegFare | null = null;
      for (const f of latest.values()) {
        if (!fare || f.priceCad < fare.priceCad) fare = { priceCad: f.priceCad, asOf: f.snapshotDate, sample: false };
      }
      if (fare) byPair.set(pairKey(from, to), { ...byPair.get(pairKey(from, to)), fare });
    }
  }

  return (from, to) => byPair.get(pairKey(from, to)) ?? {};
}

/** A city's PlaceFacts from what is stored: an airport, high-speed rail or rail only when a hub of that kind serves it. */
export function toPlaceFacts(p: StoredPlace): PlaceFacts {
  return {
    code: p.code,
    name: p.name,
    countryIso: p.countryIso,
    lat: p.lat,
    lon: p.lon,
    airport: p.hubs.some((h) => h.kind === "airport"),
    hsr: p.hubs.some((h) => h.kind === "station" && h.stationKind === "hsr"),
    rail: p.hubs.some((h) => h.kind === "station" && h.stationKind !== "maglev" && h.stationKind !== "metro"),
  };
}

/** Where a place is and what serves it; a city with no hubs on record is assumed to have an airport. */
export async function placeFacts(travel: TravelRepository, codes: string[]): Promise<Map<string, PlaceFacts>> {
  const places = await travel.places(codes);
  return new Map(
    places.map((p) => {
      const f = toPlaceFacts(p);
      if (!p.hubs.length) f.airport = true;
      return [p.code, f];
    }),
  );
}

/** Who travels and in what Cabin, for picking how each stop is reached. */
export interface ArriveTrip {
  travellers: number;
  /** The Comfort style's flight level (1-4). */
  cabin: number;
}

/**
 * How each stop of a stop list is reached, from the places and Evidence already loaded: the first by air, each later
 * one by the Leg estimate's best mode from the stop before (a train Osaka to Kyoto, a flight Seoul to Osaka). A city
 * with no facts is reached by air.
 */
export function pickArriveModes(codes: readonly string[], facts: ReadonlyMap<string, PlaceFacts>, evidence: EvidenceLookup, trip: ArriveTrip): ArriveMode[] {
  return codes.map((code, i) => {
    const prev = i > 0 ? facts.get(codes[i - 1]!) : undefined;
    const here = facts.get(code);
    return prev && here ? quoteLeg(prev, here, { travellers: trip.travellers, cabin: trip.cabin, evidence: evidence(prev.code, here.code) }).best.arriveMode : "flight";
  });
}

/** How each stop of a stop list is reached (see pickArriveModes), looking up the places and the Evidence between consecutive stops, with Live fares for `date`. */
export async function arriveModes(travel: TravelRepository, codes: readonly string[], trip: ArriveTrip & { date: string | null }): Promise<ArriveMode[]> {
  if (!codes.length) return [];
  const [facts, evidence] = await Promise.all([
    placeFacts(travel, [...new Set(codes)]),
    loadLegEvidence(
      travel,
      codes.slice(1).map((to, i) => ({ from: codes[i]!, to })),
      { date: trip.date },
    ),
  ]);
  return pickArriveModes(codes, facts, evidence, trip);
}
