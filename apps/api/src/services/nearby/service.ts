import type { LibraryActivity, NearbyParams, NearbyPlace, NearbyResponse } from "@gadaboo/contracts";
import {
  distanceKm,
  goLinks,
  NEARBY_MAX_RESULTS,
  NEARBY_WIDE_RADIUS_KM,
  nearbyRadius,
  rankNearby,
  type NearbyCandidate,
} from "@gadaboo/rules";
import type { Repositories } from "../../repositories";
import type { Weather } from "./weather";

/** The most places read in full before ranking (the closest ones). */
const CANDIDATE_CAP = 120;

/** "Is it already ours": an idea someone added, a planned place, or one the group voted up. */
export const onList = (a: Pick<LibraryActivity, "catalogue" | "plannedIn" | "ups">) => a.catalogue !== true || a.plannedIn.length > 0 || (a.ups ?? 0) > 0;

/**
 * "Near you now": the trip's pinned places (catalogue and ideas) around a point, ranked for this moment by
 * packages/rules/src/nearby.ts. The point is used for this answer only: it is never stored, logged or sent anywhere
 * except, rounded to about 10 km, to the weather forecast.
 */
export function createNearby(deps: { repos: Repositories; weather: Weather; now?: () => Date }) {
  const { repos, weather } = deps;
  const now = deps.now ?? (() => new Date());

  async function find(tripId: string, userId: string, params: NearbyParams): Promise<NearbyResponse> {
    const point = { lat: params.lat, lon: params.lon };
    const at = params.at ?? now().toISOString().slice(0, 16);
    const date = at.slice(0, 10);
    const minute = Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));

    // The forecast and the taste are asked for while the places load.
    const rain = weather.rainSoon(point.lat, point.lon);
    const liked = repos.nearby.likedCategories(tripId, userId).catch(() => new Set<string>());
    const pins = (await repos.nearby.pins(tripId, point, NEARBY_WIDE_RADIUS_KM, CANDIDATE_CAP))
      .map((p) => ({ ...p, km: distanceKm(point, p) }))
      .filter((p) => p.km <= NEARBY_WIDE_RADIUS_KM);
    const km = new Map(pins.map((p) => [p.id, p.km]));
    const cards = pins.length ? await repos.activities.list(tripId, userId, { ids: pins.map((p) => p.id) }) : [];
    const byId = new Map(cards.map((a) => [a.id, a]));

    const candidates: NearbyCandidate[] = cards.map((a) => ({
      id: a.id,
      distanceKm: km.get(a.id) ?? NEARBY_WIDE_RADIUS_KM,
      category: a.category ?? null,
      tags: [...a.tags, ...(a.enrichment?.tags ?? [])],
      bestTime: a.enrichment?.bestTime ?? null,
      indoor: a.enrichment?.indoor ?? null,
      when: a.when ?? null,
      openingHours: a.openingHours ?? null,
      myVote: a.myVote,
      ups: a.ups ?? 0,
      downs: a.downs ?? 0,
      onList: onList(a),
      rank: a.rank ?? null,
    }));
    const radiusKm = nearbyRadius(candidates);
    const [rainSoon, likedCategories] = await Promise.all([rain, liked]);
    // A per-person taste profile (feature 6, User.tasteJson) isn't stored yet: votes are the taste for now.
    const ranked = rankNearby(
      candidates.filter((c) => c.distanceKm <= radiusKm),
      { date, minute, rainSoon, likedCategories },
      radiusKm,
    ).slice(0, NEARBY_MAX_RESULTS);

    const places: NearbyPlace[] = ranked.flatMap((r) => {
      const activity = byId.get(r.id);
      if (!activity || activity.lat == null || activity.lon == null) return [];
      return [
        {
          activity,
          distanceM: Math.round((km.get(r.id)! * 1000) / 10) * 10,
          walkMin: r.walkMin,
          why: r.why,
          onList: onList(activity),
          open: r.open.state,
          go: goLinks({ title: activity.title, lat: activity.lat, lon: activity.lon, countryIso: activity.countryIso }),
        },
      ];
    });
    return { places, radiusKm, rainSoon, at };
  }

  return { find };
}

export type Nearby = ReturnType<typeof createNearby>;
