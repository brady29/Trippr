import type { MediaItem } from "@trippr/contracts";
import { mediaSearchText, mentionsPlace, placeKeywords, socialVideo } from "@trippr/rules";
import type { MediaPlace } from "../../repositories/media";
import type { Repositories } from "../../repositories";
import { commonsFiles, commonsNear, commonsSearch, rankNearbyFiles, toMediaItem, wikidataFiles, type CommonsDeps } from "./commons";
import { youtubeShorts, type YouTubeDeps } from "./youtube";

/**
 * Photos and short clips for swipe cards, all of them about the place. For each one, in this order:
 *   1. the clip the group shared (TikTok, YouTube, Instagram), played by the platform;
 *   2. short YouTube videos whose title names the place (when a YOUTUBE_API_KEY is set);
 *   3. its Wikidata photo and video;
 *   4. Wikimedia Commons photos found by searching for it ("Chongqing hot pot");
 *   5. for sights only, photos taken near its pin whose file name names it.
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

/** What a place's media were looked up from: when this changes, the cache is stale. */
export const mediaKey = (p: MediaPlace, youtube = false) =>
  [LOOKUP_VERSION, youtube ? "yt" : "", p.url ?? "", p.wikidataQid ?? "", p.lat?.toFixed(4) ?? "", p.lon?.toFixed(4) ?? "", p.title].join("|");

export type MediaDeps = CommonsDeps & { youtube?: YouTubeDeps | null };

export async function lookUpMedia(deps: MediaDeps, place: MediaPlace, log?: Log): Promise<MediaItem[]> {
  const items: MediaItem[] = [];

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
    }
  }

  if (place.wikidataQid) {
    try {
      const files = await wikidataFiles(deps, place.wikidataQid);
      const hits = await commonsFiles(deps, [...files.images, ...files.videos]);
      add(hits.map(toMediaItem));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: wikidata lookup failed");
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
    }
  }

  const food = FOOD.test(place.category ?? "") || FOOD.test(place.title);
  if (!food && keywords.length && place.lat != null && place.lon != null && photos() < 2 && items.length < MAX_ITEMS) {
    try {
      const radius = BIG_PLACES.test(place.category ?? "") ? 400 : 200;
      const near = (await commonsNear(deps, place.lat, place.lon, radius)).filter((f) => mentionsPlace(f.title, keywords));
      add(rankNearbyFiles(near, place.title, MAX_ITEMS).map(toMediaItem));
    } catch (error) {
      log?.warn({ err: String(error), activityId: place.id }, "media: nearby photos lookup failed");
    }
  }
  return items;
}

/** How long a lookup stays good: TikTok stills expire, and an empty answer is worth trying again sooner. */
export function ttlDaysFor(items: MediaItem[]): number {
  if (items.some((i) => i.kind === "embed" && i.provider === "tiktok" && i.poster)) return 2;
  return items.length ? 30 : 7;
}

export function createMedia(deps: { repos: Repositories; enabled: boolean; commons: CommonsDeps; youtube?: YouTubeDeps | null; log?: Log; now?: () => number }) {
  const youtubeOn = Boolean(deps.youtube);
  const key = (p: MediaPlace) => mediaKey(p, youtubeOn);
  const now = deps.now ?? Date.now;

  async function forActivities(tripId: string, ids: string[]): Promise<Record<string, MediaItem[]>> {
    const places = await deps.repos.media.places(tripId, ids);
    const out: Record<string, MediaItem[]> = Object.fromEntries(places.map((p) => [p.id, []]));
    const cached = await deps.repos.media.cached(places.map((p) => p.id));
    const stale: MediaPlace[] = [];
    for (const p of places) {
      const hit = cached.get(p.id);
      const fresh = hit && hit.key === key(p) && now() - Date.parse(hit.fetchedAt) < hit.ttlDays * 86_400_000;
      if (hit) out[p.id] = hit.items;
      if (!fresh) stale.push(p);
    }
    // Without lookups (tests, MEDIA=off) a clip the group shared still shows: it needs no call.
    if (!deps.enabled) {
      for (const p of stale) if (!out[p.id]!.length) out[p.id] = await lookUpMedia({ ...deps.commons, fetchImpl: offline }, p);
      return out;
    }

    // Look up the rest a few at a time, within a time budget; what doesn't finish is tried on the next request.
    const deadline = now() + BUDGET_MS;
    const queue = [...stale];
    const worker = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        if (now() > deadline) return;
        const items = await lookUpMedia({ ...deps.commons, youtube: deps.youtube ?? null }, p, deps.log);
        out[p.id] = items;
        await deps.repos.media.save(p.id, items, key(p), ttlDaysFor(items), new Date(now()).toISOString()).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    return out;
  }

  return { forActivities };
}

/** A fetch that never reaches the network, for when lookups are off. */
const offline = (async () => {
  throw new Error("media lookups are off");
}) as unknown as typeof fetch;

export type Media = ReturnType<typeof createMedia>;
