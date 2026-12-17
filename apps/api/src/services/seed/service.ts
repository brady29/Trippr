import { SEED_MAX_CITIES, SEED_MAX_DAYS, SEED_MAX_MORE, SEED_MAX_PLACES, type City, type SeedPlace, type SeedResult } from "@gadaboo/contracts";
import type { Repositories } from "../../repositories";
import type { ExtractedItem } from "../inbox/reader";
import type { SeedFound, SeedFoundPlace, SeedInput } from "./reader";

/**
 * Turning what the seed reader found into a SeedResult the web can trust: cities matched to cities Gadaboo knows,
 * every string cut to size, links kept only when they're http(s), and a long list split into the first
 * SEED_MAX_PLACES (ideas straight away) and the rest (waiting in the trip's inbox for a person).
 */

export const INSTAGRAM_MESSAGE = "Gadaboo couldn't read that Instagram post. Send a screenshot of it instead.";
export const UNREADABLE_LINK_MESSAGE = "Gadaboo couldn't open that link. Send a screenshot of the post instead, or paste its caption.";
export const NOTHING_FOUND_MESSAGE = "No places or cities found in that. Try a screenshot that names them, or plan the trip yourself.";

const TAG = /^[a-z0-9][a-z0-9 -]*$/;

export const fold = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const cut = (v: string | null | undefined, max: number) => {
  const t = v?.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max).trim() : null;
};

export function safeUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const s = u.toString();
    return s.length <= 2000 ? s : null;
  } catch {
    return null;
  }
}

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^(www|m)\./, "") : "";
  } catch {
    return "";
  }
};
export const isInstagram = (url: string | null) => {
  const host = hostOf(url);
  return host === "instagram.com" || host.endsWith(".instagram.com") || host === "instagr.am";
};

/** Looks up a city by its code or its name (and country). */
export interface CityResolver {
  byCode(code: string): Promise<City | null>;
  byName(name: string, countryIso: string | null): Promise<City | null>;
  countryName(iso: string): Promise<string | null>;
}

/** The resolver over the graph: a known code, else the best name match in the right country. */
export function graphCityResolver(repos: Pick<Repositories, "cities">): CityResolver {
  const codes = new Map<string, Promise<City | null>>();
  const names = new Map<string, Promise<City | null>>();
  return {
    byCode(code) {
      const key = code.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(key)) return Promise.resolve(null);
      if (!codes.has(key)) codes.set(key, repos.cities.get(key));
      return codes.get(key)!;
    },
    byName(name, countryIso) {
      const key = `${fold(name)}|${countryIso ?? ""}`;
      if (!fold(name)) return Promise.resolve(null);
      if (!names.has(key)) {
        names.set(
          key,
          repos.cities.search(name.trim().slice(0, 80), 8).then((found) => pickCity(found, name, countryIso)),
        );
      }
      return names.get(key)!;
    },
    async countryName(iso) {
      return (await repos.cities.countryNames([iso])).get(iso) ?? null;
    },
  };
}

/** The best of a city search's results for this name: the same name in the right country, then the same name, then the right country. */
export function pickCity(found: City[], name: string, countryIso: string | null): City | null {
  const want = fold(name);
  const sameName = (c: City) => fold(c.name) === want;
  const inCountry = (c: City) => !countryIso || c.countryIso === countryIso;
  return found.find((c) => sameName(c) && inCountry(c)) ?? (countryIso ? null : (found.find(sameName) ?? null)) ?? found.find((c) => inCountry(c) && fold(c.name).startsWith(want)) ?? null;
}

const iso2 = (v: string | null | undefined) => {
  const t = v?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(t) ? t : null;
};

function cleanTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 24)).filter((t) => TAG.test(t)))].slice(0, 3);
}

/** What to say when the seed found nothing to start from; null when it found something. */
export function seedMessage(found: Pick<SeedFound, "readable">, input: Pick<SeedInput, "url" | "file">, foundSomething: boolean): string | null {
  if (foundSomething) return null;
  if (input.url && !input.file && isInstagram(input.url)) return INSTAGRAM_MESSAGE;
  if (input.url && !input.file && !found.readable) return UNREADABLE_LINK_MESSAGE;
  return NOTHING_FOUND_MESSAGE;
}

/** The SeedResult for what the reader found. */
export async function buildSeedResult(found: SeedFound, input: Pick<SeedInput, "url" | "file">, resolve: CityResolver): Promise<SeedResult> {
  const url = safeUrl(input.url);

  // Cities: each matched to a city Gadaboo knows, in order, once each.
  const cities: City[] = [];
  for (const c of found.cities.slice(0, SEED_MAX_CITIES * 2)) {
    if (cities.length >= SEED_MAX_CITIES) break;
    const name = cut(c.name, 80);
    const city = (c.cityCode ? await resolve.byCode(c.cityCode) : null) ?? (name ? await resolve.byName(name, iso2(c.countryIso) ?? iso2(found.country)) : null);
    if (city && !cities.some((x) => x.code === city.code)) cities.push(city);
  }

  // Places: one per name, each placed in a known city when it can be (a post about one city puts them all there).
  const placeCity = async (p: SeedFoundPlace): Promise<City | null> => {
    const byCode = p.cityCode ? (cities.find((c) => c.code === p.cityCode!.trim().toUpperCase()) ?? (await resolve.byCode(p.cityCode))) : null;
    if (byCode) return byCode;
    const name = cut(p.cityName, 80);
    if (name) return cities.find((c) => fold(c.name) === fold(name)) ?? (await resolve.byName(name, iso2(found.country) ?? cities[0]?.countryIso ?? null));
    return cities.length === 1 ? cities[0]! : null;
  };
  const places: SeedPlace[] = [];
  const seen = new Set<string>();
  for (const p of found.places) {
    if (places.length >= SEED_MAX_PLACES + SEED_MAX_MORE) break;
    const name = cut(p.name, 120);
    if (!name || seen.has(fold(name))) continue;
    seen.add(fold(name));
    const city = await placeCity(p);
    places.push({
      name,
      cityCode: city?.code ?? null,
      cityName: city?.name ?? cut(p.cityName, 80),
      url: safeUrl(p.url) ?? url,
      note: cut(p.note, 280),
      tags: cleanTags(p.tags),
    });
  }
  // A place's city that wasn't in the cities list joins it (it's somewhere the trip should go).
  for (const p of places) {
    if (cities.length >= SEED_MAX_CITIES) break;
    if (p.cityCode && !cities.some((c) => c.code === p.cityCode)) {
      const city = await resolve.byCode(p.cityCode);
      if (city) cities.push(city);
    }
  }

  const countryIso = iso2(found.country) ?? cities[0]?.countryIso ?? null;
  const countryName = countryIso ? (cities.find((c) => c.countryIso === countryIso)?.countryName ?? (await resolve.countryName(countryIso))) : null;
  const days = typeof found.suggestedDays === "number" && Number.isFinite(found.suggestedDays) ? Math.round(found.suggestedDays) : null;
  const foundSomething = cities.length > 0 || places.length > 0;
  return {
    title: cut(found.title, 80),
    country: countryIso && countryName ? { iso: countryIso, name: countryName } : null,
    cities,
    suggestedDays: days && days >= 1 ? Math.min(days, SEED_MAX_DAYS) : null,
    notes: cut(found.notes, 500),
    places: places.slice(0, SEED_MAX_PLACES),
    more: places.slice(SEED_MAX_PLACES, SEED_MAX_PLACES + SEED_MAX_MORE),
    url,
    message: seedMessage(found, input, foundSomething),
  };
}

/**
 * A seed's places as the inbox reader's items, so they go through the inbox's lookup and apply path. A place keeps
 * its own link; the link the trip started from (one post naming many places) goes in its note instead, since two
 * ideas in a city with the same link are the same idea.
 */
export function seedItems(places: readonly SeedPlace[], fallbackUrl: string | null): ExtractedItem[] {
  return places.map((p) => {
    const from = !p.url && fallbackUrl ? `From ${fallbackUrl}` : null;
    const note = [p.note, from].filter(Boolean).join(" ").slice(0, 240) || null;
    return {
      kind: "activity" as const,
      summary: `${p.name}${p.cityName ? `, ${p.cityName}` : ""} (from the link the trip started with)`,
      leg: null,
      stay: null,
      expense: null,
      activity: { title: p.name, cityCode: p.cityCode, url: p.url ?? null, tags: p.tags, costCad: null, note },
    };
  });
}
