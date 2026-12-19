import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dailyEstimateCad, quoteLeg, type BudgetStyle, type LegEvidence, type LegQuote, type PlaceFacts } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import { loadLegEvidence, placeFacts } from "../leg-evidence";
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
          if (existsSync(join(seedDir, "areas.json"))) {
            const file = JSON.parse(readFileSync(join(seedDir, "areas.json"), "utf8")) as { areas?: KnownArea[] };
            for (const a of file.areas ?? []) byCity.set(a.city, [...(byCity.get(a.city) ?? []), a]);
          }
          // The neighbourhoods written with the picks (seed/picks/, docs/picks.md): for world-list cities they are
          // only there. One already in areas.json (same name) isn't listed twice.
          const dir = join(seedDir, "picks");
          for (const name of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : []) {
            try {
              const doc = JSON.parse(readFileSync(join(dir, name), "utf8")) as { city?: string; areas?: Omit<KnownArea, "city">[] };
              if (!doc.city) continue;
              const have = byCity.get(doc.city) ?? [];
              const fresh = (doc.areas ?? []).filter((a) => !have.some((h) => h.name === a.name)).map((a) => ({ ...a, city: doc.city! }));
              if (fresh.length) byCity.set(doc.city, [...have, ...fresh]);
            } catch {
              // A broken picks file is reported by seed/validate-seed.mjs; the planners do without it.
            }
          }
        }
      } catch {
        // No seed folder (a test, or a build without it): the planners do without.
      }
    }
    return byCity.get(cityCode) ?? [];
  };
}

/** Door-to-door hours, to a tenth. */
export const hours = (min: number) => Math.round((min / 60) * 10) / 10;

/** Home as a place to fly from: trip setup assumes it has an airport. */
export const homeFacts = (home: HomePlace): PlaceFacts => ({ code: home.code, name: home.name, countryIso: home.countryIso, lat: home.lat, lon: home.lon, airport: true, hsr: false, rail: false });

/**
 * The Leg estimate as trip setup asks for it: the group's travellers and Cabin, with the Evidence loaded for the
 * pair. The planner's travel tool and the Flights step both price through here, so they show the same fare.
 */
export function setupLeg(a: PlaceFacts, b: PlaceFacts, trip: { travellers: number; style: BudgetStyle }, evidence: LegEvidence): LegQuote {
  return quoteLeg(a, b, { travellers: trip.travellers, cabin: trip.style.flight, evidence });
}

export function createPlannerTools(deps: {
  repos: Repositories;
  style: BudgetStyle;
  travellers: number;
  home: HomePlace | null;
  /** The day Live fares are looked up for: the trip's start date. */
  date: string | null;
  knownAreas: (cityCode: string) => KnownArea[];
}): PlannerTools {
  const { repos, style } = deps;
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
        placeFacts(repos.travel, unique),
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
      const facts = await placeFacts(repos.travel, codes);
      const home = deps.home;
      const a: PlaceFacts | undefined = from === "HOME" ? (home ? homeFacts(home) : undefined) : facts.get(from.toUpperCase());
      const b = facts.get(to.toUpperCase());
      if (!a || !b) return null;
      const evidence = await loadLegEvidence(repos.travel, [{ from: a.code, to: b.code }], { date: deps.date });
      const quote = setupLeg(a, b, deps, evidence(a.code, b.code));
      const options = quote.options.slice(0, 3).map((o) => ({ mode: o.mode, hours: hours(o.minutes), perPersonCad: o.perPersonCad, priced: o.cost.source }));
      return { from: a.name, to: b.name, km: quote.km, options };
    },
  };
}
