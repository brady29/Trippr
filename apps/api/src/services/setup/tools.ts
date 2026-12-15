import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dailyEstimateCad, distanceKm, flightClassFactor, travelOptions, type BudgetStyle, type PlaceFacts } from "@gadaboo/rules";
import type { GraphClient } from "../../db/graph";
import type { Repositories } from "../../repositories";
import { cypher } from "../../repositories/queries";
import type { CityDetails, HomePlace, PlaceSummary, PlannerTools, TravelBetween } from "./types";

export interface KnownArea {
  city: string;
  name: string;
  vibes: string[];
  lat: number | null;
  lon: number | null;
}

/**
 * Neighbourhoods worth staying in that Gadaboo already suggests (seed/areas.json: suggestions for a group to vote
 * on, not recommendations). Read once; an empty list when the file isn't there.
 */
export function loadKnownAreas(seedDir: string | null): (cityCode: string) => KnownArea[] {
  let byCity: Map<string, KnownArea[]> | null = null;
  return (cityCode) => {
    if (!byCity) {
      byCity = new Map();
      try {
        if (seedDir) {
          const file = JSON.parse(readFileSync(join(seedDir, "areas.json"), "utf8")) as { areas?: KnownArea[] };
          for (const a of file.areas ?? []) byCity.set(a.city, [...(byCity.get(a.city) ?? []), a]);
        }
      } catch {
        // No seed folder (a test, or a build without it): the planners do without.
      }
    }
    return byCity.get(cityCode) ?? [];
  };
}

type FactsRow = {
  code: string;
  name: string;
  lat: number;
  lon: number;
  countryIso: string;
  hubs: { kind: string | null; stationKind: string | null }[];
};

function toFacts(r: FactsRow): PlaceFacts {
  const hubs = (r.hubs ?? []).filter((h) => h && h.kind);
  return {
    code: r.code,
    name: r.name,
    countryIso: r.countryIso,
    lat: Number(r.lat),
    lon: Number(r.lon),
    airport: hubs.some((h) => h.kind === "airport"),
    hsr: hubs.some((h) => h.kind === "station" && h.stationKind === "hsr"),
    rail: hubs.some((h) => h.kind === "station" && h.stationKind !== "maglev" && h.stationKind !== "metro"),
  };
}

/** Where a place is and what serves it; a city with no hubs on record is assumed to have an airport. */
export async function placeFacts(db: GraphClient, codes: string[]): Promise<Map<string, PlaceFacts>> {
  if (!codes.length) return new Map();
  const rows = await db.query<FactsRow>(cypher("travel/facts", db.dialect), { codes }, { readOnly: true });
  return new Map(
    rows.map((r) => {
      const f = toFacts(r);
      if (!r.hubs?.some((h) => h && h.kind)) f.airport = true;
      return [f.code, f];
    }),
  );
}

const round5 = (n: number) => Math.round(n / 5) * 5;
const hours = (min: number) => Math.round((min / 60) * 10) / 10;

export function createPlannerTools(deps: {
  db: GraphClient;
  repos: Repositories;
  style: BudgetStyle;
  travellers: number;
  home: HomePlace | null;
  knownAreas: (cityCode: string) => KnownArea[];
}): PlannerTools {
  const { db, repos, style } = deps;
  const summary = (c: { code: string; name: string; countryIso: string; countryName: string; lat: number; lon: number; population?: number | null }): PlaceSummary => ({
    code: c.code,
    name: c.name,
    countryIso: c.countryIso,
    countryName: c.countryName,
    lat: c.lat,
    lon: c.lon,
    population: c.population ?? null,
  });

  return {
    async searchPlaces(query) {
      const found = await repos.cities.search(query.slice(0, 80), 10);
      return found.slice(0, 10).map((c) => summary({ ...c, population: null }));
    },

    async citiesInCountry(countryIso, limit = 10) {
      const rows = await repos.setup.countryCities([countryIso.toUpperCase()], Math.min(20, Math.max(1, limit)));
      return rows.sort((a, b) => b.ideas - a.ideas || (b.population ?? 0) - (a.population ?? 0)).map((r) => ({ ...summary(r), ideas: r.ideas }));
    },

    async cityDetails(codes) {
      const unique = [...new Set(codes.map((c) => c.toUpperCase()))].slice(0, 12);
      const [cities, facts, ideas] = await Promise.all([
        repos.cities.getMany(unique),
        placeFacts(db, unique),
        repos.setup.cityIdeas(unique),
      ]);
      const out: CityDetails[] = [];
      for (const code of unique) {
        const c = cities.get(code);
        if (!c) continue;
        const daily = dailyEstimateCad(c.countryIso, style);
        const f = facts.get(code);
        out.push({
          ...summary({ ...c, population: null }),
          ideas: ideas.get(code) ?? 0,
          dailyPerPersonCad: Math.round(daily.stay + daily.food + daily.activities + daily.local),
          knownAreas: deps.knownAreas(code).map((a) => ({ name: a.name, vibes: a.vibes })),
          airport: f?.airport ?? true,
          rail: f?.rail ?? false,
        });
      }
      return out;
    },

    async travel(from, to): Promise<TravelBetween | null> {
      const codes = [from, to].filter((c) => c !== "HOME").map((c) => c.toUpperCase());
      const facts = await placeFacts(db, codes);
      const home = deps.home;
      const a: PlaceFacts | undefined =
        from === "HOME"
          ? home
            ? { code: home.code, name: home.name, countryIso: home.countryIso, lat: home.lat, lon: home.lon, airport: true, hsr: false, rail: false }
            : undefined
          : facts.get(from.toUpperCase());
      const b = facts.get(to.toUpperCase());
      if (!a || !b) return null;
      const km = Math.round(distanceKm(a, b));
      const options = travelOptions(a, b, [], { travellers: deps.travellers }).map((o) => ({
        mode: o.mode,
        hours: hours(o.minutes),
        perPersonCad: round5(o.mode === "flight" ? o.costPerPersonCad * flightClassFactor(style.flight) : o.costPerPersonCad),
      }));
      if (!options.length) options.push({ mode: "flight", hours: hours(175 + (km / 750) * 60), perPersonCad: round5((50 + km * 0.11) * flightClassFactor(style.flight)) });
      return { from: a.name, to: b.name, km, options: options.slice(0, 3) };
    },
  };
}
