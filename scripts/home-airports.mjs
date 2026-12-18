// Writes apps/web/public/data/home-airports.json: the airports and cities the welcome page's "Based out of" box
// searches, before anyone has signed in (the API's city search needs an account). Made from the seed files, so run it
// again whenever they change:
//
//   node scripts/home-airports.mjs
//
// apps/web/src/lib/home-airports.test.ts fails when the file is out of step with the seed.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));

/** The file's contents, from the seed. Exported so the test can check the committed file against it. */
export function build() {
  const seedCities = read("seed/cities.json");
  const world = read("seed/world/cities.json");
  const countries = [...read("seed/countries.json"), ...read("seed/world/countries.json").countries];
  const hubs = read("seed/hubs.json").hubs.filter((h) => h.kind === "airport");
  const worldAirports = read("seed/world/airports.json").airports;

  const countryName = Object.fromEntries(countries.map((c) => [c.iso, c.name]));
  const countryTz = Object.fromEntries(countries.map((c) => [c.iso, c.tz]));
  const population = world.seedPopulation ?? {};

  /** Every city by code: the hand-picked ones first, so they keep their details. */
  const cities = new Map();
  for (const c of seedCities) cities.set(c.code, { ...c, population: population[c.code] ?? c.population ?? 0, tz: c.tz ?? countryTz[c.country] });
  for (const c of world.cities) if (!cities.has(c.code)) cities.set(c.code, c);

  /** Airports by IATA code: a hand-curated hub wins over the world list's row. */
  const airports = new Map();
  for (const h of hubs) airports.set(h.code, { code: h.code, name: h.name, cityCode: h.cityCode, lat: h.lat, lon: h.lon, large: true });
  for (const a of worldAirports) if (!airports.has(a.code)) airports.set(a.code, a);

  const tzs = [];
  const tzIndex = (tz) => {
    if (!tz) return -1;
    let i = tzs.indexOf(tz);
    if (i < 0) i = tzs.push(tz) - 1;
    return i;
  };
  const round = (n) => Math.round(n * 100) / 100;

  // Cities biggest first, so the search can break ties by where a row is in the list.
  const cityRows = [...cities.values()]
    .filter((c) => countryName[c.country])
    .sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || a.code.localeCompare(b.code))
    .map((c) => [c.code, c.name, c.country, round(c.lat), round(c.lon), tzIndex(c.tz)]);
  const known = new Set(cityRows.map((r) => r[0]));
  const airportRows = [...airports.values()]
    .filter((a) => known.has(a.cityCode))
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((a) => [a.code, a.name, a.cityCode, round(a.lat), round(a.lon), a.large ? 1 : 0]);
  const used = new Set(cityRows.map((r) => r[2]));
  return {
    countries: Object.fromEntries(Object.entries(countryName).filter(([iso]) => used.has(iso)).sort(([a], [b]) => a.localeCompare(b))),
    tzs,
    cities: cityRows,
    airports: airportRows,
  };
}

/** One row a line, so a change to the seed shows up as a small diff. */
export function serialise(data) {
  const rows = (list) => list.map((r) => `    ${JSON.stringify(r)}`).join(",\n");
  return `{\n  "countries": ${JSON.stringify(data.countries)},\n  "tzs": ${JSON.stringify(data.tzs)},\n  "cities": [\n${rows(data.cities)}\n  ],\n  "airports": [\n${rows(data.airports)}\n  ]\n}\n`;
}

export const OUT = "apps/web/public/data/home-airports.json";

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const data = build();
  mkdirSync(join(root, dirname(OUT)), { recursive: true });
  writeFileSync(join(root, OUT), serialise(data));
  console.log(`${OUT}: ${data.airports.length} airports, ${data.cities.length} cities, ${Object.keys(data.countries).length} countries`);
}
