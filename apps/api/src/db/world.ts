import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GraphClient } from "./graph";
import { foldName } from "../repositories/cities";
import { cypher } from "../repositories/queries";

/**
 * The world beyond the hand-picked trip: every country, about 11,000 cities
 * (50,000 people or more, capitals, and towns with their own airport) and the
 * airports with scheduled flights, from seed/world/ (GeoNames and OurAirports;
 * scripts/world-data.py builds them). Loaded once per version of the files:
 * a marker records which version is in the graph, so a restart skips it.
 */

interface WorldCountry {
  iso: string;
  name: string;
  color?: string | null;
  tz?: string | null;
}
interface WorldCity {
  code: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  tz?: string | null;
  population?: number | null;
}
interface WorldAirport {
  code: string;
  name: string;
  lat: number;
  lon: number;
  cityCode: string;
  large?: boolean;
}

export interface WorldResult {
  loaded: boolean;
  countries: number;
  cities: number;
  airports: number;
}

const BATCH = 1000;

function chunks<T>(rows: T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export async function loadWorld(
  db: GraphClient,
  options: { seedDir: string; now?: () => string; force?: boolean },
): Promise<WorldResult> {
  const dir = join(options.seedDir, "world");
  const files = ["countries.json", "cities.json", "airports.json"].map((f) => join(dir, f));
  if (!files.every(existsSync)) return { loaded: false, countries: 0, cities: 0, airports: 0 };
  const texts = files.map((f) => readFileSync(f, "utf8"));
  const [countriesFile, citiesFile, airportsFile] = texts.map((t) => JSON.parse(t)) as [
    { countries: WorldCountry[] },
    { cities: WorldCity[]; seedPopulation?: Record<string, number> },
    { airports: WorldAirport[]; asOf?: string },
  ];
  const counts = { countries: countriesFile.countries.length, cities: citiesFile.cities.length, airports: airportsFile.airports.length };

  const version = createHash("sha1").update(texts.join("\n")).digest("hex").slice(0, 12);
  const marker = `world-data:${version}`;
  const [done] = await db.query<{ id: string }>(cypher("explorer/marker-get", db.dialect), { id: marker });
  if (done && !options.force) return { loaded: false, ...counts };

  await db.query(cypher("seed/country", db.dialect), {
    countries: countriesFile.countries.map((c) => ({ iso: c.iso, name: c.name, color: c.color ?? null, visaRule: null, tz: c.tz ?? null })),
  });
  for (const rows of chunks(citiesFile.cities)) {
    await db.query(cypher("seed/city", db.dialect), {
      cities: rows.map((c) => ({ code: c.code, name: c.name, country: c.country, lat: c.lat, lon: c.lon, kind: "city", tz: c.tz ?? null, population: c.population ?? null, searchName: foldName(c.name) })),
    });
  }
  // The hand-picked cities get their populations too, so search ranks them alongside the rest.
  const seedPopulation = Object.entries(citiesFile.seedPopulation ?? {}).map(([code, population]) => ({ code, population }));
  if (seedPopulation.length) await db.query(cypher("seed/city-population", db.dialect), { rows: seedPopulation });

  // Airports join the stations and airports of the trip graph; the hand-curated ones (same code) are left as they are.
  const names = new Map([...citiesFile.cities].map((c) => [c.code, c.name]));
  for (const rows of chunks(airportsFile.airports)) {
    await db.query(cypher("seed/airports", db.dialect), {
      airports: rows.map((a) => ({
        hubId: a.code,
        code: a.code,
        name: a.name,
        lat: a.lat,
        lon: a.lon,
        cityCode: a.cityCode,
        cityName: names.get(a.cityCode) ?? null,
        asOf: airportsFile.asOf ?? null,
      })),
    });
  }

  await db.query(cypher("explorer/marker-set", db.dialect), { id: marker, now: (options.now ?? (() => new Date().toISOString()))() });
  return { loaded: true, ...counts };
}
