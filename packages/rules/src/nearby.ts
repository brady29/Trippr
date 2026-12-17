import { weekday, withinRange } from "./dates";
import { friendlyTime, openState, parseOpeningHours } from "./opening-hours";
import type { When } from "./types";

/**
 * "Near you now" on the Today page: which places around you are worth walking to right now. Pure: the API finds the
 * candidates and the weather, this ranks them and says why.
 */

/** Look this far first; widen to the second radius when fewer than NEARBY_MIN_RESULTS are that close. */
export const NEARBY_RADIUS_KM = 1.5;
export const NEARBY_WIDE_RADIUS_KM = 5;
export const NEARBY_MIN_RESULTS = 3;
export const NEARBY_MAX_RESULTS = 6;

/** Walking pace, and how much longer real streets are than a straight line. */
const WALK_KMH = 4.5;
const DETOUR = 1.2;

/** Minutes on foot for a straight-line distance: 4.5 km/h, plus 20% for the streets. At least 1. */
export function walkingMinutes(km: number): number {
  return Math.max(1, Math.ceil((km * DETOUR * 60) / WALK_KMH));
}

/** "350 m" or "1.2 km". */
export function distanceLabel(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${(Math.round(km * 10) / 10).toFixed(1)} km`;
}

// --- time of day --------------------------------------------------------------------------------

const MEALS = new Set(["restaurant", "street_food"]);
const CAFES = new Set(["cafe", "dessert_bakery"]);
const NIGHT = new Set(["bar", "nightlife"]);
const EVENING_OK = new Set(["performance", "cinema", "onsen_spa", "shopping", "arcade_gaming", "electronics", "market"]);

export interface TimeFit {
  /** 0 (a poor time for it) to 1 (just right). */
  score: number;
  /** Said only when the time is a reason to go: "Good for lunch". */
  reason: string | null;
}

const between = (m: number, from: number, to: number) => (from <= to ? m >= from && m < to : m >= from || m < to);
const h = (hours: number) => hours * 60;

/** The enrichment's best time as minutes of the day. */
const BEST: Record<string, [number, number, string]> = {
  morning: [h(6), h(12), "Best in the morning"],
  afternoon: [h(12), h(17), "Best in the afternoon"],
  evening: [h(17), h(21), "Best in the evening"],
  night: [h(20), h(3), "Best at night"],
};

/** How well a place fits the time: food at meal times, bars after 8 pm, sights in daylight. */
export function timeFit(p: { category?: string | null; tags?: readonly string[]; bestTime?: string | null }, minute: number): TimeFit {
  const category = p.category ?? "";
  const food = MEALS.has(category) || (!category && p.tags?.includes("food"));
  let fit: TimeFit;
  if (food) {
    if (between(minute, h(11), h(14.5))) fit = { score: 1, reason: "Good for lunch" };
    else if (between(minute, h(17.5), h(21.5))) fit = { score: 1, reason: "Good for dinner" };
    else if (between(minute, h(6.5), h(10))) fit = { score: 0.6, reason: "Good for breakfast" };
    else if (between(minute, h(21.5), h(24))) fit = { score: 0.5, reason: null };
    else fit = { score: 0.3, reason: null };
  } else if (CAFES.has(category)) {
    fit = between(minute, h(7), h(18)) ? { score: 0.9, reason: between(minute, h(14), h(17)) ? "Good for an afternoon break" : null } : { score: 0.2, reason: null };
  } else if (NIGHT.has(category)) {
    if (between(minute, h(20), h(3))) fit = { score: 1, reason: "Good for a drink tonight" };
    else if (between(minute, h(17), h(20))) fit = { score: 0.5, reason: null };
    else fit = { score: 0, reason: null };
  } else if (EVENING_OK.has(category)) {
    fit = between(minute, h(10), h(22)) ? { score: 0.8, reason: null } : { score: 0.2, reason: null };
    if (category === "performance" && between(minute, h(18), h(22))) fit = { score: 1, reason: "Good for the evening" };
  } else {
    // Sights: daylight.
    fit = between(minute, h(8), h(18)) ? { score: 0.9, reason: null } : between(minute, h(18), h(21)) ? { score: 0.4, reason: null } : { score: 0.1, reason: null };
  }
  const best = p.bestTime ? BEST[p.bestTime] : undefined;
  if (best) {
    if (between(minute, best[0], best[1])) return { score: 1, reason: fit.reason ?? best[2] };
    return { score: fit.score * 0.7, reason: fit.reason };
  }
  return fit;
}

// --- open now -----------------------------------------------------------------------------------

export type OpenNow = { state: "open"; until: number | null } | { state: "closed"; opensAt: number | null } | { state: "unknown" };

/**
 * Open now, from the place's fixed dates (`when`: a market only on Saturdays is closed on a Tuesday) and its OSM
 * opening hours. Unknown when neither says.
 */
export function openNow(p: { when?: When | null; openingHours?: string | null }, date: string, minute: number): OpenNow {
  const when = p.when;
  if (when) {
    const on = "on" in when ? when.on === date : "from" in when ? withinRange(date, when.from, when.to) : when.weekdays.includes(weekday(date));
    if (!on) return { state: "closed", opensAt: null };
  }
  const hours = parseOpeningHours(p.openingHours);
  if (!hours) return { state: "unknown" };
  const s = openState(hours, weekday(date), minute);
  return s.open ? { state: "open", until: s.until } : { state: "closed", opensAt: s.opensAt };
}

// --- ranking ------------------------------------------------------------------------------------

/** Category names for "You liked other cafes". Categories not listed say "places like this". */
const PLURAL: Record<string, string> = {
  restaurant: "restaurants",
  street_food: "street food places",
  cafe: "cafes",
  dessert_bakery: "bakeries",
  bar: "bars",
  nightlife: "night spots",
  museum: "museums",
  gallery: "galleries",
  temple_shrine: "temples and shrines",
  place_of_worship: "places of worship",
  park_garden: "parks and gardens",
  viewpoint: "viewpoints",
  market: "markets",
  shopping: "shops",
  landmark: "landmarks",
  historic_site: "historic sites",
  castle_palace: "castles and palaces",
  onsen_spa: "spas",
  performance: "shows",
};

export interface NearbyCandidate {
  id: string;
  distanceKm: number;
  category?: string | null;
  tags?: readonly string[];
  bestTime?: string | null;
  /** From the enrichment: true indoors, false outdoors, null unknown. */
  indoor?: boolean | null;
  when?: When | null;
  openingHours?: string | null;
  myVote: -1 | 0 | 1;
  ups: number;
  downs: number;
  /** Already in the trip: an idea someone added, a planned place, or one the group voted up. */
  onList: boolean;
  /** The catalogue's rank in its city, 1 = best. */
  rank?: number | null;
}

export interface NearbyContext {
  /** Local date and time where you are. */
  date: string;
  minute: number;
  /** Rain in the next 2 hours; null when the forecast is unknown. */
  rainSoon: boolean | null;
  /** Categories you voted up elsewhere in the trip (taste). */
  likedCategories?: ReadonlySet<string>;
  /** Tags from your own taste profile, when there is one. */
  tasteTags?: ReadonlySet<string>;
}

export interface RankedNearby {
  id: string;
  score: number;
  open: OpenNow;
  walkMin: number;
  /** "You voted it up · open until 11 pm". */
  why: string;
}

/** Each part of the score, so the order is easy to reason about (and to test). */
const W = { open: 3, unknownOpen: 1, closed: -5, onList: 2, time: 2, myUp: 1.5, groupUp: 0.4, liked: 0.8, taste: 0.6, rainIndoor: 1.5, rainOutdoor: -1.5, distance: 1.5, ranked: 0.3 };

function openLine(o: OpenNow): string | null {
  if (o.state === "open") return o.until === null ? "Open 24 hours" : `Open until ${friendlyTime(o.until)}`;
  if (o.state === "closed") return o.opensAt === null ? "Closed now" : `Closed now, opens at ${friendlyTime(o.opensAt)}`;
  return null;
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/**
 * The best places first: open now, a good fit for the time of day, your taste and the group's, ideas already in the
 * trip, indoors when rain is coming, then the closest. Places you voted down are left out.
 */
export function rankNearby(candidates: readonly NearbyCandidate[], ctx: NearbyContext, radiusKm: number): RankedNearby[] {
  const out: RankedNearby[] = [];
  for (const c of candidates) {
    if (c.myVote < 0) continue;
    const open = openNow(c, ctx.date, ctx.minute);
    const fit = timeFit(c, ctx.minute);
    const liked = Boolean(c.category && ctx.likedCategories?.has(c.category));
    const taste = Boolean(ctx.tasteTags && (c.tags ?? []).some((t) => ctx.tasteTags!.has(t)));
    const groupUps = Math.max(0, c.ups - c.downs - (c.myVote > 0 ? 1 : 0));
    const rainy = ctx.rainSoon === true && c.indoor != null;

    let score = open.state === "open" ? W.open : open.state === "closed" ? W.closed : W.unknownOpen;
    score += fit.score * W.time;
    if (c.onList) score += W.onList;
    if (c.myVote > 0) score += W.myUp;
    score += Math.min(groupUps, 3) * W.groupUp;
    if (liked) score += W.liked;
    if (taste) score += W.taste;
    if (rainy) score += c.indoor ? W.rainIndoor : W.rainOutdoor;
    score -= Math.min(1, c.distanceKm / radiusKm) * W.distance;
    if (c.rank != null && c.rank <= 20) score += W.ranked;

    const why: string[] = [];
    if (c.myVote > 0) why.push("You voted it up");
    else if (groupUps > 0) why.push(groupUps === 1 ? "Someone in the group voted it up" : `${groupUps} of the group voted it up`);
    else if (liked) why.push(`You liked other ${PLURAL[c.category!] ?? "places like this"}`);
    const openText = openLine(open);
    if (openText) why.push(openText);
    if (rainy && c.indoor) why.push("Indoors, and rain is on the way");
    else if (fit.reason && why.length < 2) why.push(fit.reason);
    if (!why.length) why.push(c.rank != null && c.rank <= 20 ? "One of the best-known places here" : "Close by");
    out.push({
      id: c.id,
      score: Math.round(score * 1000) / 1000,
      open,
      walkMin: walkingMinutes(c.distanceKm),
      why: why.slice(0, 3).map((s, i) => (i === 0 ? s : lowerFirst(s))).join(" · "),
    });
  }
  const distance = new Map(candidates.map((c) => [c.id, c.distanceKm]));
  return out.sort((a, b) => b.score - a.score || distance.get(a.id)! - distance.get(b.id)! || a.id.localeCompare(b.id));
}

/**
 * Which radius to use: the near one when at least NEARBY_MIN_RESULTS places you didn't vote down are that close,
 * else the wide one.
 */
export function nearbyRadius(candidates: readonly Pick<NearbyCandidate, "distanceKm" | "myVote">[]): number {
  const close = candidates.filter((c) => c.myVote >= 0 && c.distanceKm <= NEARBY_RADIUS_KM).length;
  return close >= NEARBY_MIN_RESULTS ? NEARBY_RADIUS_KM : NEARBY_WIDE_RADIUS_KM;
}

// --- going there --------------------------------------------------------------------------------

export interface DirectionsLink {
  kind: "google-maps" | "apple-maps" | "amap";
  label: string;
  url: string;
}

/**
 * Walking directions from wherever you are (the maps app knows; your location is never in the link). Google Maps
 * then Apple Maps; in mainland China, Amap then Apple Maps, since Google Maps is blocked there.
 */
export function goLinks(p: { title: string; lat: number; lon: number; countryIso?: string | null }): DirectionsLink[] {
  const point = `${p.lat},${p.lon}`;
  const google = new URLSearchParams({ api: "1", destination: point, travelmode: "walking" });
  const apple = new URLSearchParams({ daddr: point, dirflg: "w", q: p.title });
  const links: DirectionsLink[] = [
    { kind: "google-maps", label: "Google Maps", url: `https://www.google.com/maps/dir/?${google.toString()}` },
    { kind: "apple-maps", label: "Apple Maps", url: `https://maps.apple.com/?${apple.toString()}` },
  ];
  if (p.countryIso === "CN") {
    const amap = new URLSearchParams({ to: `${p.lon},${p.lat},${p.title}`, mode: "walk", coordinate: "wgs84", callnative: "1", src: "gadaboo" });
    return [{ kind: "amap", label: "Amap", url: `https://uri.amap.com/navigation?${amap.toString()}` }, links[1]!];
  }
  return links;
}
