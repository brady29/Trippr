import type { City, PathLeg, PathResult } from "@gadaboo/contracts";
import { distanceKm } from "@gadaboo/rules";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum } from "./util";

type CityRow = {
  city: { code: string; name: string; lat: number; lon: number; population?: number | null; searchName?: string | null };
  countryIso: string;
  countryName: string;
  guide?: "full" | "basic" | null;
};

/** Lower case without accents, so "sao paulo" finds São Paulo and "zurich" Zürich. */
export const foldName = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

const toCity = (r: CityRow): City => ({
  code: r.city.code,
  name: r.city.name,
  lat: num(r.city.lat),
  lon: num(r.city.lon),
  countryIso: r.countryIso,
  countryName: r.countryName,
  ...(r.guide ? { guide: r.guide } : {}),
});

/** Modes that count as "a train exists". */
export const RAIL_LINK_MODES = ["hsr", "train", "maglev"];

export function citiesRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async search(text: string, limit: number): Promise<City[]> {
      const needle = foldName(text);
      const rows = await db.query<CityRow>(q("cities/search"), { q: needle, limit: 200 }, read);
      // The exact name first, then names starting with the text (or its code), then the rest; bigger places first within each.
      const rank = (r: CityRow) => {
        const name = r.city.searchName ?? foldName(r.city.name);
        if (name === needle) return 0;
        if (name.startsWith(needle) || r.city.code.toLowerCase() === needle) return 1;
        if (name.split(/[\s-]+/).some((w) => w.startsWith(needle))) return 2;
        return 3;
      };
      return rows
        .map((r) => ({ r, rank: rank(r), pop: num(r.city.population ?? 0) }))
        .sort((a, b) => a.rank - b.rank || b.pop - a.pop || a.r.city.name.localeCompare(b.r.city.name))
        .slice(0, limit)
        .map(({ r }) => toCity(r));
    },

    /** Cities within `km` of a point, nearest first, with how far each is. */
    async near(lat: number, lon: number, km: number): Promise<{ city: City; km: number; searchName: string }[]> {
      const dLat = km / 111;
      const dLon = km / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      const rows = await db.query<CityRow>(q("cities/near"), { south: lat - dLat, north: lat + dLat, west: lon - dLon, east: lon + dLon }, read);
      return rows
        .map((r) => ({ city: toCity(r), km: distanceKm({ lat, lon }, { lat: num(r.city.lat), lon: num(r.city.lon) }), searchName: r.city.searchName ?? foldName(r.city.name) }))
        .filter((r) => r.km <= km)
        .sort((a, b) => a.km - b.km);
    },

    /** Which of these codes are already used by a city. */
    async codesTaken(codes: string[]): Promise<Set<string>> {
      const rows = await db.query<{ code: string }>(q("cities/codes-taken"), { codes }, read);
      return new Set(rows.map((r) => r.code));
    },

    async createTown(town: { code: string; name: string; countryIso: string; lat: number; lon: number; population: number | null; osmId: string | null; userId: string; now: string }): Promise<City | null> {
      const [row] = await db.query<CityRow>(q("cities/create-town"), { ...town, searchName: foldName(town.name) });
      return row ? toCity(row) : null;
    },

    /** Names of the countries Gadaboo knows, by ISO code. */
    async countryNames(isos: string[]): Promise<Map<string, string>> {
      const rows = await db.query<{ iso: string; name: string }>(q("cities/countries"), { isos }, read);
      return new Map(rows.map((r) => [r.iso, r.name]));
    },

    async get(code: string): Promise<City | null> {
      const [row] = await db.query<CityRow>(q("cities/get"), { code }, read);
      return row ? toCity(row) : null;
    },

    async getMany(codes: string[]): Promise<Map<string, City>> {
      const rows = await db.query<CityRow>(q("cities/get-many"), { codes }, read);
      return new Map(rows.map((r) => [r.city.code, toCity(r)]));
    },

    /** Pathfinding over stored LINK edges (stretch feature 9). */
    async path(from: string, to: string, by: PathResult["by"], railOnly: boolean): Promise<Omit<PathResult, "cities"> & { codes: string[] }> {
      const params = { from, to, weight: by, modes: railOnly ? RAIL_LINK_MODES : [] };
      // Rail-only needs a filter on edge properties, which only the portable query supports.
      const name = railOnly ? "paths/weighted" : by === "hops" ? "paths/hops" : "paths/weighted";
      const text = railOnly ? cypher(name, db.dialect, { portable: true }) : q(name);
      const [row] = await db.query<{ cities: string[]; legs: Record<string, unknown>[] }>(text, params, {
        readOnly: true,
      });
      if (!row || !row.cities?.length) {
        return { found: false, by, railOnly, codes: [], legs: [], totalMinutes: null, totalCostCad: null };
      }
      const legs: PathLeg[] = row.legs.map((e, i) => ({
        from: row.cities[i]!,
        to: row.cities[i + 1]!,
        mode: String(e.mode),
        minutes: optNum(e.minutes),
        costCad: optNum(e.costCad),
        source: (e.source as string | null) ?? null,
        asOf: (e.asOf as string | null) ?? null,
      }));
      const sum = (key: "minutes" | "costCad") =>
        legs.every((l) => l[key] != null) ? legs.reduce((t, l) => t + (l[key] ?? 0), 0) : null;
      return {
        found: true,
        by,
        railOnly,
        codes: row.cities,
        legs,
        totalMinutes: sum("minutes"),
        totalCostCad: sum("costCad"),
      };
    },
  };
}
