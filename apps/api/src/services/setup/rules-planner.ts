import { INTEREST_LABEL, PACE_NIGHTS, distanceKm, orderByNearest, type Interest } from "@gadaboo/rules";
import type { KnownArea } from "./tools";
import type { Plan, Planner, PlannerInput, PlannerTools } from "./types";

/** Which interests each kind of neighbourhood suits (the vibes in seed/areas.json). */
const VIBE_FOR: Partial<Record<Interest, string[]>> = {
  food: ["food"],
  culture: ["culture"],
  history: ["culture"],
  art: ["culture"],
  nightlife: ["nightlife"],
  relaxing: ["quiet", "beach"],
  beaches: ["beach"],
  nature: ["quiet", "nature"],
  shopping: ["central", "shopping"],
  photography: ["culture"],
};

/** Cities closer than this to one already chosen are skipped when filling a country (Osaka next to Kobe). */
const TOO_CLOSE_KM = 40;

/**
 * Trip setup without a language model: the cities the group named, plus the best-known cities of the countries
 * they named, as many as the dates and pace allow, ordered from home; neighbourhoods from the ones Gadaboo already
 * suggests, matched to the group's interests. It never invents places, so it can't read the free-text notes.
 */
export function createRulesPlanner(knownAreas: (cityCode: string) => KnownArea[]): Planner {
  return {
    kind: "rules",
    model: null,
    async plan(input: PlannerInput, tools: PlannerTools, progress): Promise<Plan> {
      const { answers } = input;
      const perCity = PACE_NIGHTS[answers.pace];
      const mustNights = input.mustDos.length * 2;
      const nights = input.totalNights ?? Math.max(perCity * Math.max(1, answers.cityCodes.length + answers.countries.length * 2), 7);
      const slots = Math.max(1, Math.floor(Math.max(0, nights - mustNights) / perCity));

      const named = await tools.cityDetails(answers.cityCodes);
      const chosen: { code: string; lat: number; lon: number; name: string; countryName: string }[] = named.map((c) => ({
        code: c.code,
        lat: c.lat,
        lon: c.lon,
        name: c.name,
        countryName: c.countryName,
      }));
      const mustCodes = new Set(input.mustDos.map((m) => m.cityCode));

      // Countries share what's left of the slots; each gets at least one city.
      const countries = answers.countries.filter((iso) => !named.some((c) => c.countryIso === iso));
      let left = Math.max(countries.length, slots - chosen.filter((c) => !mustCodes.has(c.code)).length);
      for (const [i, iso] of countries.entries()) {
        const share = Math.max(1, Math.round(left / (countries.length - i)));
        progress(`Choosing cities in ${iso}`);
        const candidates = await tools.citiesInCountry(iso, 12);
        let added = 0;
        for (const c of candidates) {
          if (added >= share) break;
          if (chosen.some((x) => x.code === c.code || distanceKm(x, c) < TOO_CLOSE_KM)) continue;
          chosen.push({ code: c.code, lat: c.lat, lon: c.lon, name: c.name, countryName: c.countryName });
          added++;
        }
        left -= added;
      }

      const ordered = orderByNearest(chosen, input.home);
      const interests = answers.interests;
      const wanted = new Set(interests.flatMap((i) => VIBE_FOR[i] ?? []));
      const stays: Plan["stays"] = [];
      for (const c of [...ordered, ...input.mustDos.map((m) => ({ code: m.cityCode }))]) {
        if (stays.some((s) => s.cityCode === c.code)) continue;
        const areas = [...knownAreas(c.code)].sort((a, b) => score(b) - score(a));
        for (const a of areas.slice(0, 2)) {
          const match = a.vibes.filter((v) => wanted.has(v));
          stays.push({
            cityCode: c.code,
            name: a.name,
            vibes: a.vibes.slice(0, 4),
            lat: a.lat,
            lon: a.lon,
            why: match.length ? `Good for ${match.join(" and ")}, which the group likes.` : `A well-placed base: ${a.vibes.join(", ") || "central"}.`,
          });
        }
      }
      function score(a: KnownArea) {
        return a.vibes.filter((v) => wanted.has(v)).length * 2 + (a.vibes.includes("central") || a.vibes.includes("transit") ? 1 : 0);
      }

      const names = ordered.map((c) => c.name);
      const liked = interests.slice(0, 3).map((i) => INTEREST_LABEL[i].toLowerCase());
      const summary = names.length
        ? `A first draft through ${listOf(names)}${liked.length ? `, with stays chosen for ${listOf(liked)}` : ""}. Move the nights around, swap cities, and swipe on ideas as they come in.`
        : "There weren't any cities or countries to start from, so the route is empty. Add your first stop and Gadaboo fills in ideas, costs and checks as you go.";
      const tips: string[] = [];
      if (answers.notes.trim()) tips.push(`Your note ("${answers.notes.trim().slice(0, 120)}") needs the AI planner to read it; add those places by hand for now.`);
      return {
        summary,
        cities: ordered.map((c) => ({ cityCode: c.code, nights: null, why: answers.cityCodes.includes(c.code) ? "You picked it." : `One of the best-known places in ${c.countryName}.` })),
        stays,
        ideas: [],
        tips,
      };
    },
  };
}

export const listOf = (items: string[]) => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
