import { createHash } from "node:crypto";
import { CATALOGUE_ID_PREFIX } from "@gadaboo/rules";
import type { PlaceRow } from "../../repositories/catalogue";
import type { IdeaCity } from "../../repositories/ideas";
import type { Repositories } from "../../repositories";
import { foldTitle, metresBetween, PICKS_SOURCE, pickRows, samePlace, type Pick } from "./picks";
import { pickSights, sightsNear, type Sight, type WikidataDeps } from "./wikidata";

/**
 * Ideas for any city. The data pipeline's catalogue covers the trip's 108
 * cities in depth; anywhere else, the first time a route goes there, the best
 * known sights around it are looked up on Wikidata and added to the trip's
 * library as ideas (with their Wikidata ids, so the swipe cards get photos).
 * Looked up once per trip and city, one city at a time, in the background:
 * the route saves at once and the ideas arrive a few seconds later.
 *
 * Before that, a city with picks (seed/picks/, docs/picks.md) gets them, once per trip: a curated list with
 * food, views and neighbourhoods that Wikidata's best-known sights miss. Picks don't count towards "enough", so a
 * Wikidata lookup still runs (for its photos), and skips the sights the picks already have.
 */

/** A city with fewer ideas than this gets a lookup. */
const ENOUGH = 3;
const SOURCE = "wikidata";

type Log = { warn(obj: unknown, msg?: string): void; info?(obj: unknown, msg?: string): void };

export interface IdeasDeps {
  repos: Repositories;
  /** Asks Wikidata with this; null (off) looks nothing up. */
  fetch: typeof fetch | null;
  userAgent: string;
  log?: Log;
  /** The picks for a city (seed/picks/); none when left out. */
  picks?: (cityCode: string) => Pick[];
  /** Tells the trip's open pages that its ideas changed. */
  notify?: (tripId: string) => void;
  now?: () => string;
}

const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 8);

/** Activity id of a looked-up sight: per trip, since each trip keeps its own ideas and votes. */
export const liveIdeaId = (tripId: string, qid: string) => `${CATALOGUE_ID_PREFIX}wd-${qid}-${short(tripId)}`;

/** A sight as a catalogue row, ranked in the order Wikidata knows them. */
export function sightRows(tripId: string, city: IdeaCity, sights: Sight[], now: string): PlaceRow[] {
  const top = Math.max(1, ...sights.map((s) => s.sitelinks));
  return sights.map((s, i) => {
    const id = liveIdeaId(tripId, s.qid);
    const sources = [{ source: SOURCE, sourceId: s.qid, licence: "CC0-1.0" }];
    return {
      id,
      activityId: id,
      catalogueId: id,
      cityCode: city.code,
      title: s.title,
      category: s.category,
      tag: s.tag,
      score: Math.round((s.sitelinks / top) * 1000) / 1000,
      rank: i + 1,
      nSources: 1,
      lat: s.lat,
      lon: s.lon,
      address: null,
      website: s.website ?? s.article,
      phone: null,
      openingHours: null,
      nameLocal: null,
      wikidataQid: s.qid,
      sources: JSON.stringify(sources),
      sourceKeys: [`${SOURCE}:${s.qid}`],
      sourceIds: [s.qid],
      contentHash: short(JSON.stringify([s.title, s.category, s.lat, s.lon, s.description, s.website, s.article])),
      bundleDate: now.slice(0, 10),
      now,
      // Wikidata's one-line description stands in for a summary; it's written by people, so no AI label.
      enriched: true,
      summary: s.description,
      summaryAi: false,
      aiLabel: null,
      enrichTags: null,
      durationMin: null,
      bestTime: null,
      indoor: null,
      priceLevel: null,
      goodFor: null,
      displayName: null,
      genericName: false,
      enrichModel: null,
      enrichPromptVersion: null,
      enrichedAt: s.description ? now : null,
      cover: null,
    };
  });
}

export function createIdeas(deps: IdeasDeps) {
  const now = deps.now ?? (() => new Date().toISOString());
  /** Trip and city pairs checked since this process started, so a busy route page doesn't re-ask the graph. */
  const checked = new Set<string>();
  // One lookup at a time: the query service asks clients not to run requests in parallel.
  let queue: Promise<unknown> = Promise.resolve();
  const wikidata: WikidataDeps | null = deps.fetch ? { fetchImpl: deps.fetch, userAgent: deps.userAgent } : null;

  const picksFor = deps.picks ?? (() => []);

  /** Add a city's picks to the trip, once. Picks the trip already has under another id (same name or pin) are left out. */
  async function addPicks(tripId: string, city: IdeaCity): Promise<number> {
    const picks = picksFor(city.code);
    const key = `picks:${tripId}:${city.code}`;
    if (!picks.length || (await deps.repos.ideas.tried(key))) return 0;
    const known = (await deps.repos.ideas.known(tripId, [city.code])).get(city.code) ?? [];
    const fresh = picks.filter((p) => !known.some((k) => samePlace(p, k)));
    const stamp = now();
    const all = pickRows(tripId, city.code, fresh, stamp);
    const taken = await deps.repos.ideas.existing(all.map((r) => r.id));
    const rows = all.filter((r) => !taken.has(r.id));
    if (rows.length) {
      await deps.repos.catalogue.create(tripId, rows);
      await deps.repos.ideas.markLive(rows.map((r) => r.id), PICKS_SOURCE);
      const byId = new Map(fresh.map((p, i) => [all[i]!.id, p]));
      await deps.repos.ideas.pickDetails(
        rows.map((r) => {
          const p = byId.get(r.id)!;
          return { id: r.id, pickId: p.id, costCad: p.costCad ?? null, mapsQuery: p.mapsQuery, overtureId: p.verified?.id ?? null };
        }),
        stamp,
        "picks-v1",
      );
    }
    await deps.repos.ideas.markTried(key, stamp);
    deps.log?.info?.({ tripId, city: city.code, added: rows.length }, "ideas: added picks");
    return rows.length;
  }

  /** Look up and add ideas for one city now, unless it has enough or was looked up before. Returns how many were added. */
  async function fill(tripId: string, city: IdeaCity): Promise<number> {
    const picked = await addPicks(tripId, city);
    const added = picked + (await lookUp(tripId, city));
    if (picked) deps.notify?.(tripId);
    return added;
  }

  async function lookUp(tripId: string, city: IdeaCity): Promise<number> {
    const key = `ideas:${tripId}:${city.code}`;
    if (!wikidata || city.ideas - (city.picks ?? 0) >= ENOUGH || (await deps.repos.ideas.tried(key))) return 0;
    const picks = picksFor(city.code);
    const covered = (s: Sight) =>
      picks.some((p) => {
        const names = [foldTitle(p.title), foldTitle(p.nameLocal)];
        return names.includes(foldTitle(s.title)) || metresBetween(p, s) < 30;
      });
    const sights = pickSights(await sightsNear(wikidata, city)).filter((s) => !covered(s));
    const all = sightRows(tripId, city, sights, now());
    const taken = await deps.repos.ideas.existing(all.map((r) => r.id));
    const rows = all.filter((r) => !taken.has(r.id));
    if (rows.length) {
      await deps.repos.catalogue.create(tripId, rows);
      await deps.repos.ideas.markLive(rows.map((r) => r.id), SOURCE);
    }
    // Marked even when nothing was found, so a quiet town isn't asked about on every visit.
    await deps.repos.ideas.markTried(key, now());
    deps.log?.info?.({ tripId, city: city.code, added: rows.length }, "ideas: looked up a city");
    if (rows.length) deps.notify?.(tripId);
    return rows.length;
  }

  /**
   * Make sure each of these cities has some ideas. Returns at once; lookups
   * run one after another in the background. The promise settles when they're
   * done (for tests and jobs); callers on a request don't wait for it.
   */
  function ensure(tripId: string, cityCodes: string[]): Promise<void> {
    if (!wikidata && !deps.picks) return Promise.resolve();
    const fresh = [...new Set(cityCodes)].filter((c) => !checked.has(`${tripId}:${c}`));
    if (!fresh.length) return Promise.resolve();
    for (const c of fresh) checked.add(`${tripId}:${c}`);
    const run = queue.then(async () => {
      const cities = await deps.repos.ideas.cities(tripId, fresh);
      for (const city of cities) {
        try {
          await fill(tripId, city);
        } catch (error) {
          // Not marked as tried: the next process (or restart) tries again.
          checked.delete(`${tripId}:${city.code}`);
          deps.log?.warn({ err: String(error), tripId, city: city.code }, "ideas: lookup failed");
        }
      }
    });
    queue = run.catch(() => {});
    return run.catch(() => {});
  }

  return { ensure, fill };
}

export type Ideas = ReturnType<typeof createIdeas>;
