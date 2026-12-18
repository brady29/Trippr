import type { City } from "@gadaboo/contracts";

/*
 * "Based out of" on the welcome page: the airports someone signed out can choose as home, and the search over them.
 * The list is public/data/home-airports.json (made by scripts/home-airports.mjs from the seed files), fetched the
 * first time the box is used, because the API's own city search needs an account. A town with no airport of its own
 * finds the airports nearest to it, so "Guelph" offers Toronto Pearson.
 */

/** The file as written: rows as arrays, to keep it small. */
export interface HomeAirportFile {
  countries: Record<string, string>;
  tzs: string[];
  /** code, name, country ISO, lat, lon, index into `tzs` (-1 when unknown); biggest city first. */
  cities: [string, string, string, number, number, number][];
  /** IATA code, name, the city it serves, lat, lon, 1 when it is a large airport. */
  airports: [string, string, string, number, number, number][];
}

export interface HomeCity {
  code: string;
  name: string;
  countryIso: string;
  countryName: string;
  lat: number;
  lon: number;
  tz: string | null;
  /** Its place in the list by population: 0 is the biggest city. */
  rank: number;
}

export interface HomeAirport {
  /** The IATA code. */
  code: string;
  name: string;
  lat: number;
  lon: number;
  large: boolean;
  city: HomeCity;
}

export interface AirportBook {
  airports: HomeAirport[];
  cities: HomeCity[];
  /** A city's airports, the one most people fly from first. */
  byCity: Map<string, HomeAirport[]>;
  byCode: Map<string, HomeAirport>;
}

/** One row of the search's answer. */
export interface AirportMatch {
  airport: HomeAirport;
  /** Set when the airport is the nearest to a town that has none: the town typed, and how far away it is. */
  near?: { name: string; km: number };
}

/** Lower case, accents removed: "São Paulo" is found by "sao paulo". The same folding the API's city search uses. */
export const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** The airport most people mean in a city that has several big ones; the rest follow in the list's order. */
const MAIN: Record<string, string> = {
  LON: "LHR",
  NYC: "JFK",
  PAR: "CDG",
  TYO: "HND",
  CHI: "ORD",
  WAS: "IAD",
  MIL: "MXP",
  ROM: "FCO",
  SEL: "ICN",
  OSA: "KIX",
  BJS: "PEK",
  SHA: "PVG",
  MOW: "SVO",
  SAO: "GRU",
  RIO: "GIG",
  BUE: "EZE",
  IST: "IST",
  JKT: "CGK",
  TPE: "TPE",
  BKK: "BKK",
  DXB: "DXB",
  HOU: "IAH",
  DAL: "DFW",
  SYD: "SYD",
  MEL: "MEL",
  KUL: "KUL",
  JNB: "JNB",
  MEX: "MEX",
  CAI: "CAI",
  THR: "IKA",
};
export const MAIN_AIRPORTS: Readonly<Record<string, string>> = MAIN;

const EARTH_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;
/** Great-circle distance in kilometres. */
export function kmBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

type Folded = { fold: string };
const folded = new WeakMap<object, Folded>();
const foldedName = (o: { name: string }) => {
  let f = folded.get(o);
  if (!f) folded.set(o, (f = { fold: fold(o.name) }));
  return f.fold;
};

const foldedCountries = new Map<string, string>();
const foldedCountry = (name: string) => {
  let f = foldedCountries.get(name);
  if (f === undefined) foldedCountries.set(name, (f = fold(name)));
  return f;
};

/** Reads the file into objects that point at each other. */
export function readBook(file: HomeAirportFile): AirportBook {
  const cities: HomeCity[] = file.cities.map(([code, name, countryIso, lat, lon, tz], rank) => ({
    code,
    name,
    countryIso,
    countryName: file.countries[countryIso] ?? countryIso,
    lat,
    lon,
    tz: file.tzs[tz] ?? null,
    rank,
  }));
  const cityByCode = new Map(cities.map((c) => [c.code, c]));
  const airports: HomeAirport[] = [];
  const byCity = new Map<string, HomeAirport[]>();
  for (const [code, name, cityCode, lat, lon, large] of file.airports) {
    const city = cityByCode.get(cityCode);
    if (!city) continue;
    const airport = { code, name, lat, lon, large: large === 1, city };
    airports.push(airport);
    const list = byCity.get(cityCode);
    if (list) list.push(airport);
    else byCity.set(cityCode, [airport]);
  }
  for (const [cityCode, list] of byCity) {
    const main = MAIN[cityCode];
    list.sort((a, b) => Number(b.code === main) - Number(a.code === main) || Number(b.large) - Number(a.large) || a.code.localeCompare(b.code));
  }
  return { airports, cities, byCity, byCode: new Map(airports.map((a) => [a.code, a])) };
}

let loading: Promise<AirportBook> | null = null;
/** Fetches the list once; a failed fetch is tried again the next time it is asked for. */
export function loadAirportBook(): Promise<AirportBook> {
  loading ??= fetch("/data/home-airports.json")
    .then((res) => {
      if (!res.ok) throw new Error(`airports ${res.status}`);
      return res.json() as Promise<HomeAirportFile>;
    })
    .then(readBook)
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

/** How far a town may be from an airport for the airport to be offered as its own. */
const NEAR_KM = 400;

/**
 * The airports to offer for a place: first the big airport of the biggest city within reach, since that is where
 * most flights leave from (Toronto Pearson for Guelph, before Waterloo's own small airport), then the nearest others.
 */
export function nearestAirports(book: AirportBook, place: { lat: number; lon: number }, count = 3): { airport: HomeAirport; km: number }[] {
  const all = book.airports
    .map((airport) => ({ airport, km: kmBetween(place, airport) }))
    .filter((a) => a.km <= NEAR_KM)
    .sort((a, b) => a.km - b.km);
  if (!all.length) return [];
  const reach = Math.max(100, all[0]!.km * 1.5);
  const placeIn = (a: HomeAirport) => book.byCity.get(a.city.code)?.indexOf(a) ?? 0;
  const [hub] = all.filter((a) => a.km <= reach && a.airport.large).sort((a, b) => a.airport.city.rank - b.airport.city.rank || placeIn(a.airport) - placeIn(b.airport));
  return (hub ? [hub, ...all.filter((a) => a !== hub)] : all).slice(0, count);
}

/** 0 the whole name, 1 the name starts with it, 2 a later word starts with it, -1 no match. */
function nameTier(name: string, q: string): number {
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  const at = name.indexOf(q);
  return at > 0 && /[\s\-(/,.']/.test(name[at - 1]!) ? 2 : -1;
}

/**
 * The airports for what someone typed: an airport's code or name, a city, a town near one, or a country. Best first:
 * an exact code, then the city or airport whose name it is, then names starting with it; bigger cities first within
 * each, and a city's main airport before its others.
 */
export function searchAirports(book: AirportBook, text: string, limit = 7): AirportMatch[] {
  const q = fold(text);
  if (!q) return [];
  const found = new Map<string, { match: AirportMatch; score: number }>();
  const offer = (match: AirportMatch, score: number) => {
    const was = found.get(match.airport.code);
    if (!was || score < was.score) found.set(match.airport.code, { match, score });
  };
  // Scores: the tier in the thousands of thousands, then the city's size, then the airport's place in its city.
  const score = (tier: number, city: HomeCity, place: number) => tier * 1e7 + city.rank * 10 + place;

  // Towns are looked at biggest first, and each costs a pass over every airport: a few are enough to fill the list.
  let towns = 0;

  const exact = q.length === 3 ? book.byCode.get(q.toUpperCase()) : undefined;
  if (exact) offer({ airport: exact }, -1);

  for (const city of book.cities) {
    const own = book.byCity.get(city.code);
    const cityTier = nameTier(foldedName(city), q);
    const countryTier = q.length >= 3 ? nameTier(foldedCountry(city.countryName), q) : -1;
    if (own) {
      own.forEach((airport, place) => {
        const airportTier = nameTier(foldedName(airport), q);
        const tier = Math.min(cityTier < 0 ? 9 : cityTier + 1, airportTier < 0 ? 9 : airportTier + 1.5, countryTier < 0 ? 9 : countryTier + 5);
        // A country's name lists the main airport of each of its cities, not every airfield.
        if (tier < 9 && !(tier >= 5 && place > 0)) offer({ airport }, score(tier, city, place));
      });
    } else if (cityTier >= 0 && cityTier <= 1 && towns < limit) {
      towns++;
      // A town with no airport: the ones nearest to it, after the cities that have their own.
      nearestAirports(book, city).forEach(({ airport, km }, place) => offer({ airport, near: { name: city.name, km: Math.round(km) } }, score(cityTier + 3, city, place)));
    }
  }
  return [...found.values()]
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((f) => f.match);
}

/** A guess at home from the browser's time zone: the main airport of the biggest city in it. Null when there is none. */
export function airportForTimeZone(book: AirportBook, tz: string | null | undefined): HomeAirport | null {
  if (!tz) return null;
  for (const city of book.cities) {
    if (city.tz !== tz) continue;
    const main = book.byCity.get(city.code)?.find((a) => a.large);
    if (main) return main;
  }
  return null;
}

/** The airport's city as the rest of the app knows a city, for the new-trip form's "Flying from". */
export const cityOf = (airport: HomeAirport): City => asCity(airport.city);

/** "Toronto Pearson (YYZ)". */
export const airportLabel = (a: Pick<HomeAirport, "name" | "code">) => `${a.name} (${a.code})`;

/** A city from the list as the rest of the app knows a city. */
function asCity(c: HomeCity): City {
  return { code: c.code, name: c.name, lat: c.lat, lon: c.lon, countryIso: c.countryIso, countryName: c.countryName, tz: c.tz };
}

/** Somewhere to go, for the welcome page's "Where to?": a city Gadaboo knows, or a whole country. */
export type HomePlace = { kind: "city"; city: City } | { kind: "country"; country: { iso: string; name: string; cities: number } };

/** Countries and cities for what someone typed: up to two countries first, then cities, bigger first. */
export function searchPlaces(book: AirportBook, text: string, limit = 7): HomePlace[] {
  const q = fold(text);
  if (!q) return [];
  const countries = new Map<string, { name: string; cities: number; tier: number }>();
  const cities: { city: HomeCity; tier: number }[] = [];
  for (const city of book.cities) {
    const was = countries.get(city.countryIso);
    if (was) was.cities++;
    else countries.set(city.countryIso, { name: city.countryName, cities: 1, tier: q.length >= 2 ? nameTier(foldedCountry(city.countryName), q) : -1 });
    const tier = nameTier(foldedName(city), q);
    if (tier >= 0) cities.push({ city, tier });
  }
  const topCountries = [...countries.entries()]
    .filter(([, c]) => c.tier >= 0)
    .sort(([, a], [, b]) => a.tier - b.tier || b.cities - a.cities)
    .slice(0, 2)
    .map(([iso, c]): HomePlace => ({ kind: "country", country: { iso, name: c.name, cities: c.cities } }));
  // The list is biggest first already, and sort keeps that order within a tier.
  const topCities = cities.sort((a, b) => a.tier - b.tier).map(({ city }): HomePlace => ({ kind: "city", city: asCity(city) }));
  return [...topCountries, ...topCities].slice(0, limit);
}
