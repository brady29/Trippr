import type { Cover } from "@gadaboo/contracts";
import { commonsFileKey } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import type { CoverCity } from "../../repositories/media";
import { commonsFiles, toMediaItem, type CommonsDeps } from "./commons";

/**
 * Cover photos for cities the bundle doesn't cover (the 10,000 world cities), looked up the first time a route
 * stops there: the city's Wikidata item (found by name, and checked to be near the city), its photo (P18) or,
 * failing that, its Wikivoyage banner (P948), with the author and licence from Commons. Kept on City.cover; a
 * city with no photo is asked about again after a month.
 */

const WIKIDATA = "https://www.wikidata.org/w/api.php";
/** How far the Wikidata item's coordinates may be from the city's to count as the same place. */
const MAX_KM = 40;
const RECHECK_DAYS = 30;

type Log = { warn(obj: unknown, msg?: string): void; info?(obj: unknown, msg?: string): void };

async function getJson(deps: CommonsDeps, params: Record<string, string>): Promise<unknown> {
  const url = `${WIKIDATA}?${new URLSearchParams({ format: "json", formatversion: "2", ...params })}`;
  const res = await deps.fetchImpl(url, { headers: { "user-agent": deps.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(deps.timeoutMs ?? 5000) });
  if (!res.ok) throw new Error(`www.wikidata.org answered ${res.status}`);
  return res.json();
}

const km = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};

type Claims = Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>;

/** The first value of a claim. */
const first = (claims: Claims | undefined, prop: string): unknown => claims?.[prop]?.[0]?.mainsnak?.datavalue?.value;

/**
 * Of the items a name search found (in search order), the first near the city with a photo or banner: its file
 * and which property named it. Null when none is.
 */
export function pickCityFile(body: unknown, order: string[], city: { lat: number | null; lon: number | null }): { qid: string; file: string; property: "P18" | "P948" } | null {
  const entities = (body as { entities?: Record<string, { claims?: Claims }> })?.entities ?? {};
  for (const qid of order) {
    const claims = entities[qid]?.claims;
    const coord = first(claims, "P625") as { latitude?: number; longitude?: number } | undefined;
    if (city.lat != null && city.lon != null) {
      if (typeof coord?.latitude !== "number" || typeof coord.longitude !== "number") continue;
      if (km(city.lat, city.lon, coord.latitude, coord.longitude) > MAX_KM) continue;
    }
    const image = first(claims, "P18");
    if (typeof image === "string" && image) return { qid, file: image, property: "P18" };
    const banner = first(claims, "P948");
    if (typeof banner === "string" && banner) return { qid, file: banner, property: "P948" };
  }
  return null;
}

/** A city's cover from Wikidata and Commons; null when it has none worth showing (no licence, not a photo). */
export async function lookUpCityCover(deps: CommonsDeps, city: CoverCity): Promise<Cover | null> {
  const search = (await getJson(deps, { action: "wbsearchentities", search: city.name, language: "en", type: "item", limit: "7" })) as { search?: { id?: string }[] };
  const ids = (search.search ?? []).map((s) => s.id).filter((id): id is string => typeof id === "string" && /^Q\d+$/.test(id));
  if (!ids.length) return null;
  const picked = pickCityFile(await getJson(deps, { action: "wbgetentities", ids: ids.join("|"), props: "claims" }), ids, city);
  if (!picked) return null;
  const [hit] = await commonsFiles(deps, [picked.file]);
  if (!hit) return null;
  const item = toMediaItem(hit);
  // Banners are wide and short by design, so only the photo test is relaxed for them: an image with a licence.
  const image = item?.kind === "image" || (picked.property === "P948" && /^image\//.test(hit.mime));
  if (!image || !item || item.kind === "embed" || !item.credit.licence) return null;
  return { file: commonsFileKey(hit.title).replace(/_/g, " "), url: null, width: hit.width || null, height: hit.height || null, credit: item.credit };
}

export interface CityCoversDeps {
  repos: Repositories;
  enabled: boolean;
  commons: CommonsDeps;
  log?: Log;
  /** Tells the trip's open pages that a route changed (a city got its photo). */
  notify?: (tripId: string) => void;
  now?: () => number;
}

export function createCityCovers(deps: CityCoversDeps) {
  const now = deps.now ?? Date.now;
  /** Cities asked about since this process started, so a busy route page doesn't re-ask the graph. */
  const asked = new Set<string>();
  // One at a time: Wikimedia asks clients not to run requests in parallel.
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * Look up covers for these cities in the background, unless they have one or were looked up recently.
   * Returns at once; the promise settles when the lookups are done (for tests).
   */
  function ensure(tripId: string, cities: { code: string; cover?: Cover | null }[]): Promise<void> {
    if (!deps.enabled) return Promise.resolve();
    const fresh = [...new Set(cities.filter((c) => !c.cover).map((c) => c.code))].filter((c) => !asked.has(c));
    if (!fresh.length) return Promise.resolve();
    for (const c of fresh) asked.add(c);
    const run = queue.then(async () => {
      const staleBefore = new Date(now() - RECHECK_DAYS * 86_400_000).toISOString();
      const todo = await deps.repos.media.citiesToCover(fresh, staleBefore);
      let found = 0;
      for (const city of todo) {
        try {
          const cover = await lookUpCityCover(deps.commons, city);
          await deps.repos.media.setCityCover(city.code, cover, new Date(now()).toISOString());
          if (cover) found++;
        } catch (error) {
          // Not stored: the next process tries again.
          asked.delete(city.code);
          deps.log?.warn({ err: String(error), city: city.code }, "covers: city lookup failed");
        }
      }
      if (found) deps.notify?.(tripId);
    });
    queue = run.catch(() => {});
    return run.catch(() => {});
  }

  return { ensure };
}

export type CityCovers = ReturnType<typeof createCityCovers>;
