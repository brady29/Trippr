import type { MediaItem } from "@gadaboo/contracts";
import { mediaSearchText, mentionsPlace, placeKeywords, socialVideo } from "@gadaboo/rules";
import type { MediaPlace } from "../../repositories/media";
import type { Repositories } from "../../repositories";
import { createCityCovers } from "./city-covers";
import { commonsFiles, commonsNear, commonsSearch, rankNearbyFiles, toMediaItem, wikidataFiles, type CommonsDeps } from "./commons";
import { createOpenverse, openverseItem, pickOpenverse, type Openverse } from "./openverse";
import { youtubeShorts, type YouTubeDeps } from "./youtube";

/**
 * Photos and short clips for swipe cards, all of them about the place. For each one, in this order:
 *   1. the clip the group shared (TikTok, YouTube, Instagram), played by the platform;
 *   2. short YouTube videos whose title names the place (when a YOUTUBE_API_KEY is set);
 *   3. its Wikidata photo and video;
 *   4. Wikimedia Commons photos found by searching for it ("Chongqing hot pot");
 *   5. openly licensed photos from Flickr and other collections that name it, found through Openverse;
 *   6. for sights only, photos taken near its pin whose file name names it.
 * Up to five in all. Looked up once and cached in the graph; places that changed (a new pin or link) are
 * looked up again. Photos merely taken nearby are no longer shown: near a hot pot restaurant they were of
 * whatever the photographer saw (a market's pig carcasses), not of hot pot.
 */

const MAX_ITEMS = 5;
const BUDGET_MS = 8000;
const CONCURRENCY = 4;
const BIG_PLACES = /park|garden|nature|beach|mountain|lake|island|viewpoint|zoo|castle|palace|temple|shrine/i;
/** Food and drink: what matters is the dish and the room, never what's around the corner, so no nearby photos. */
const FOOD = /restaurant|street_food|cafe|dessert|bakery|bar|market|food/i;
/** Bumped when the lookup changes, so cached answers made the old way are looked up again. */
const LOOKUP_VERSION = "m2";

type Log = { warn(obj: unknown, msg?: string): void };

/** Ends the key of a lookup that also asked Openverse. Without it the lookup is otherwise the same, so it is only topped up. */
const OPENVERSE_MARK = "|ov";

/** What a place's media were looked up from: when this changes, the cache is stale. */
export const mediaKey = (p: MediaPlace, youtube = false, openverse = false) =>
  [LOOKUP_VERSION, youtube ? "yt" : "", p.url ?? "", p.wikidataQid ?? "", p.lat?.toFixed(4) ?? "", p.lon?.toFixed(4) ?? "", p.title].join("|") + (openverse ? OPENVERSE_MARK : "");

export type MediaDeps = CommonsDeps & { youtube?: YouTubeDeps | null; openverse?: Openverse | null };

const photoCount = (items: MediaItem[]) => items.filter((i) => i.kind !== "embed").length;
const itemKey = (item: MediaItem) => (item.kind === "embed" ? item.embedUrl : item.credit.sourceUrl);

/** Adds Openverse photos that name the place to a card that has fewer than three photos. Returns false when it couldn't ask. */
async function addOpenverse(deps: MediaDeps, place: MediaPlace, items: MediaItem[], log?: Log): Promise<boolean> {
  const keywords = placeKeywords(place.title, place.cityName);
  if (!deps.openverse || !keywords.length || photoCount(items) >= 3 || items.length >= MAX_ITEMS) return true;
  try {
    const hits = await deps.openverse.search(mediaSearchText(place.title, place.cityName));
    const seen = new Set(items.map(itemKey));
    for (const hit of pickOpenverse(hits, keywords, MAX_ITEMS)) {
      if (items.length >= MAX_ITEMS || photoCount(items) >= 4) break;
      const item = openverseItem(hit);
      if (seen.has(itemKey(item))) continue;
      seen.add(itemKey(item));
      items.push(item);
    }
    return true;
  } catch (error) {
    log?.warn({ err: String(error), activityId: place.id }, "media: Openverse search failed");
    return false;
  }
}

/**
 * A card looked up before Openverse was asked: its other media are kept and only Openverse is added. Null when
 * Openverse couldn't be asked, so the card is tried again later.
 */
export async function topUpMedia(deps: MediaDeps, place: MediaPlace, cached: MediaItem[], log?: Log): Promise<MediaItem[] | null> {
  const items = [...cached];
  return (await addOpenverse(deps, place, items, log)) ? items : null;
}

export async function lookUpMedia(deps: MediaDeps, place: MediaPlace, log?: Log): Promise<MediaItem[]> {
  return (await lookUpMediaResult(deps, place, log)).items;
}

/** The media for a place, and whether a source couldn't be reached (then the answer is kept for a day, not a month). */
export async function lookUpMediaResult(deps: MediaDeps, place: MediaPlace, log?: Log): Promise<{ items: MediaItem[]; failed: boolean }> {
  const items: MediaItem[] = [];
  let failed = false;

  const clip = socialVideo(place.url);
  if (clip) {
    let poster = clip.thumbUrl;
    if (!poster && clip.provider === "tiktok") {
      // TikTok's oEmbed gives a still for the card before it plays.
      try {
        const res = await deps.fetchImpl(`https://www.tiktok.com/oembed?url=${encodeURIComponent(clip.watchUrl)}`, {
          headers: { "user-agent": deps.userAgent },
          signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
        });
        if (res.ok) poster = ((await res.json()) as { thumbnail_url?: string }).thumbnail_url ?? null;
      } catch {
        poster = null;
      }
    }
    items.push({
      kind: "embed",
      provider: clip.provider,
      embedUrl: clip.embedUrl,
      poster,
      watchUrl: clip.watchUrl,
      credit: { author: "Shared by the group", licence: null, licenceUrl: null, sourceUrl: clip.watchUrl, source: { youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram" }[clip.provider] },
    });
  }

  const seen = new Set<string>(items.map((i) => (i.kind === "embed" ? i.embedUrl : i.credit.sourceUrl)));
  const add = (list: (MediaItem | null)[]) => {
    for (const item of list) {
      if (!item || items.length >= MAX_ITEMS) continue;
      const key = item.kind === "embed" ? item.embedUrl : item.credit.sourceUrl;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
  };

  const keywords = placeKeywords(place.title, place.cityName);
  const query = mediaSearchText(place.title, place.cityName);

  if (deps.youtube && keywords.length) {
    try {
      add(await youtubeShorts(deps.youtube, query, keywords, clip ? 1 : 2));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: YouTube search failed");
      failed = true;
    }
  }

  if (place.wikidataQid) {
    try {
      const files = await wikidataFiles(deps, place.wikidataQid);
      const hits = await commonsFiles(deps, [...files.images, ...files.videos]);
      add(hits.map(toMediaItem));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: wikidata lookup failed");
      failed = true;
    }
  }

  const photos = () => items.filter((i) => i.kind !== "embed").length;
  if (keywords.length && photos() < 3 && items.length < MAX_ITEMS) {
    try {
      // Search finds files by their description too, so the search's own ranking is trusted; ones that name
      // the place in the file name go first.
      const hits = (await commonsSearch(deps, query)).map((h, i) => ({ h, i, named: mentionsPlace(h.title, keywords) }));
      hits.sort((a, b) => Number(b.named) - Number(a.named) || a.i - b.i);
      add(hits.slice(0, 6).map(({ h }) => toMediaItem(h)));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: Commons search failed");
      failed = true;
    }
  }

  if (!(await addOpenverse(deps, place, items, log))) failed = true;

  const food = FOOD.test(place.category ?? "") || FOOD.test(place.title);
  if (!food && keywords.length && place.lat != null && place.lon != null && photos() < 2 && items.length < MAX_ITEMS) {
    try {
      const radius = BIG_PLACES.test(place.category ?? "") ? 400 : 200;
      const near = (await commonsNear(deps, place.lat, place.lon, radius)).filter((f) => mentionsPlace(f.title, keywords));
      add(rankNearbyFiles(near, place.title, MAX_ITEMS).map(toMediaItem));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: nearby photos lookup failed");
      failed = true;
    }
  }
  return { items, failed };
}

/** How long a lookup stays good: TikTok stills expire, and an empty answer is worth trying again sooner. */
export function ttlDaysFor(items: MediaItem[]): number {
  if (items.some((i) => i.kind === "embed" && i.provider === "tiktok" && i.poster)) return 2;
  return items.length ? 30 : 7;
}

/** A lookup that couldn't reach one of its sources is tried again the next day. */
const FAILED_TTL_DAYS = 1;

export interface MediaOptions {
  repos: Repositories;
  /** Asks Wikidata, Commons, YouTube and Openverse with this; null (off) shows only clips the group shared. */
  fetch: typeof fetch | null;
  userAgent: string;
  /** With a YouTube Data API key, cards also get short YouTube videos. */
  youtubeApiKey?: string | null;
  /** Ask Openverse too; a registered application's id and secret raise its limits. Null: don't. */
  openverse?: { clientId?: string | null; clientSecret?: string | null } | null;
  log?: Log;
  now?: () => number;
  /** Tells a trip's open pages that a route changed (one of its cities got a cover photo). */
  notify?: (tripId: string) => void;
}

export function createMedia(deps: MediaOptions) {
  const fetchImpl = deps.fetch;
  const commons: CommonsDeps = { fetchImpl: fetchImpl ?? offline, userAgent: deps.userAgent };
  const youtube: YouTubeDeps | null = fetchImpl && deps.youtubeApiKey ? { fetchImpl, apiKey: deps.youtubeApiKey } : null;
  const openverse: Openverse | null = fetchImpl && deps.openverse ? createOpenverse({ fetchImpl, userAgent: deps.userAgent, ...deps.openverse }) : null;
  const key = (p: MediaPlace) => mediaKey(p, Boolean(youtube), Boolean(openverse));
  const sources: MediaDeps = { ...commons, youtube, openverse };
  const now = deps.now ?? Date.now;

  async function forActivities(tripId: string, ids: string[]): Promise<Record<string, MediaItem[]>> {
    return forPlaces(await deps.repos.media.places(tripId, ids));
  }

  /** The same for places already read (the taste quiz's catalogue places, which belong to no trip). */
  async function forPlaces(places: MediaPlace[]): Promise<Record<string, MediaItem[]>> {
    const out: Record<string, MediaItem[]> = Object.fromEntries(places.map((p) => [p.id, []]));
    const cached = await deps.repos.media.cached(places.map((p) => p.id));
    const stale: MediaPlace[] = [];
    /** Looked up before Openverse was a source, and otherwise still good: only Openverse is asked. */
    const topUp: { place: MediaPlace; items: MediaItem[] }[] = [];
    for (const p of places) {
      const hit = cached.get(p.id);
      const inTime = hit && now() - Date.parse(hit.fetchedAt) < hit.ttlDays * 86_400_000;
      if (hit) out[p.id] = hit.items;
      if (hit && inTime && hit.key === key(p)) continue;
      if (hit && inTime && openverse && hit.key + OPENVERSE_MARK === key(p)) topUp.push({ place: p, items: hit.items });
      else stale.push(p);
    }
    // Without lookups (tests, MEDIA=off) a clip the group shared still shows: it needs no call.
    if (!fetchImpl) {
      for (const p of stale) if (!out[p.id]!.length) out[p.id] = await lookUpMedia(commons, p);
      return out;
    }

    // Look up the rest a few at a time, within a time budget; what doesn't finish is tried on the next request.
    const deadline = now() + BUDGET_MS;
    const stamp = () => new Date(now()).toISOString();
    const jobs: (() => Promise<void>)[] = [
      ...stale.map((p) => async () => {
        const { items, failed } = await lookUpMediaResult(sources, p, deps.log);
        out[p.id] = items;
        await deps.repos.media.save(p.id, items, key(p), failed ? FAILED_TTL_DAYS : ttlDaysFor(items), stamp()).catch(() => {});
      }),
      ...topUp.map(({ place, items: had }) => async () => {
        const items = await topUpMedia(sources, place, had, deps.log);
        if (!items) return;
        out[place.id] = items;
        await deps.repos.media.save(place.id, items, key(place), ttlDaysFor(items), stamp()).catch(() => {});
      }),
    ];
    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        if (now() > deadline) return;
        await job();
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
    return out;
  }

  const cityCovers = createCityCovers({ repos: deps.repos, enabled: fetchImpl != null, commons, log: deps.log, notify: deps.notify, now });

  return {
    forActivities,
    forPlaces,
    /** Cover photos for a route's cities the bundle doesn't cover, looked up in the background (MEDIA on only). */
    ensureCityCovers: cityCovers.ensure,
  };
}

/** A fetch that never reaches the network, for when lookups are off. */
const offline = (async () => {
  throw new Error("media lookups are off");
}) as unknown as typeof fetch;

export type Media = ReturnType<typeof createMedia>;
