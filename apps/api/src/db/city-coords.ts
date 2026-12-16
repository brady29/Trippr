import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { foldName } from "../repositories/cities";
import { cypher } from "../repositories/queries";
import type { GraphClient } from "./graph";

/**
 * Cities with no coordinates get them from the GeoNames world list (seed/world/cities.json) and the hand-picked
 * cities (seed/cities.json), matched by name and country (docs/mindtrip-features-spec.md, feature 9). A stop in a
 * city with no coordinates has no place on the map, so this runs after every seed and can be run by hand with
 * `pnpm map:gaps --fix`.
 */

export interface KnownCity {
  name: string;
  country: string;
  lat: number;
  lon: number;
  population?: number | null;
}

export interface CityCoordsResult {
  /** Cities that had no coordinates and now do. */
  fixed: { code: string; name: string; lat: number; lon: number }[];
  /** Cities still without coordinates: no city of that name in that country. */
  missing: { code: string; name: string; countryIso: string | null }[];
}

const key = (name: string, country: string) => `${foldName(name)}|${country.toUpperCase()}`;

/** The world's cities by name and country; the biggest place wins when two share a name. */
export function cityIndex(cities: KnownCity[]): Map<string, KnownCity> {
  const index = new Map<string, KnownCity>();
  for (const c of cities) {
    if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon) || !c.country) continue;
    const k = key(c.name, c.country);
    const had = index.get(k);
    if (!had || (c.population ?? 0) > (had.population ?? 0)) index.set(k, c);
  }
  return index;
}

/** A city's coordinates by its name and country, or null. Also tries the name without a suffix like "-shi" or " City". */
export function findCoords(index: Map<string, KnownCity>, name: string, countryIso: string | null): { lat: number; lon: number } | null {
  if (!countryIso) return null;
  const names = [name, name.replace(/(-shi|-si|-gun| city| shi)$/i, ""), name.replace(/^(city of) /i, "")];
  for (const n of names) {
    const hit = index.get(key(n, countryIso));
    if (hit) return { lat: hit.lat, lon: hit.lon };
  }
  return null;
}

/** seed/world/cities.json and seed/cities.json, as one list; empty when neither file is there. */
export function readKnownCities(seedDir: string): KnownCity[] {
  const out: KnownCity[] = [];
  const world = join(seedDir, "world", "cities.json");
  if (existsSync(world)) {
    const file = JSON.parse(readFileSync(world, "utf8")) as { cities: KnownCity[] };
    out.push(...file.cities);
  }
  const own = join(seedDir, "cities.json");
  if (existsSync(own)) out.push(...(JSON.parse(readFileSync(own, "utf8")) as KnownCity[]));
  return out;
}

export async function fillCityCoords(db: GraphClient, options: { seedDir: string; cities?: KnownCity[] }): Promise<CityCoordsResult> {
  const rows = await db.query<{ code: string; name: string; countryIso: string | null }>(cypher("cities/missing-coords", db.dialect), {}, { readOnly: true });
  if (!rows.length) return { fixed: [], missing: [] };
  const index = cityIndex(options.cities ?? readKnownCities(options.seedDir));
  const fixed: CityCoordsResult["fixed"] = [];
  const missing: CityCoordsResult["missing"] = [];
  for (const r of rows) {
    const at = findCoords(index, String(r.name ?? ""), r.countryIso ?? null);
    if (at) fixed.push({ code: r.code, name: r.name, ...at });
    else missing.push({ code: r.code, name: r.name, countryIso: r.countryIso ?? null });
  }
  if (fixed.length) await db.query(cypher("cities/set-coords", db.dialect), { rows: fixed.map((f) => ({ code: f.code, lat: f.lat, lon: f.lon })) });
  return { fixed, missing };
}
