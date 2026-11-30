/**
 * Finds a point for a place name. The first implementation is OpenStreetMap's
 * public Nominatim service, whose data may be stored and shown on our own map
 * (with the OSM attribution the map tiles already show). Its usage policy:
 * at most one request a second, a User-Agent naming the app, results cached,
 * no bulk jobs. https://operations.osmfoundation.org/policies/nominatim/
 * Only place and city names are sent, never anything about members.
 */

export interface GeoQuery {
  text: string;
  /** Biases results towards the activity's city. */
  near?: { lat: number; lon: number };
  /** ISO 3166-1 alpha-2; limits results to that country. */
  countryIso?: string | null;
}

export interface GeoResult {
  lat: number;
  lon: number;
  address: string | null;
  osmId: string | null;
}

/** A town or village found by name, to add as a city. */
export interface TownHit {
  name: string;
  lat: number;
  lon: number;
  countryIso: string;
  /** The state, province or county, to tell same-named towns apart. */
  region: string | null;
  population: number | null;
  osmId: string | null;
}

export interface Geocoder {
  name: string;
  search(query: GeoQuery): Promise<GeoResult | null>;
  /** Towns and villages by name (one request per search a person asks for; never as they type). */
  towns?(text: string): Promise<TownHit[]>;
}

export const noGeocoder: Geocoder = { name: "none", search: async () => null };

/** Runs tasks one at a time with at least `gapMs` between their starts. */
export function spacedQueue(gapMs: number, now = () => Date.now(), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  let tail: Promise<unknown> = Promise.resolve();
  let last = -Infinity;
  return function run<T>(task: () => Promise<T>): Promise<T> {
    const next = tail.then(async () => {
      const wait = last + gapMs - now();
      if (wait > 0) await sleep(wait);
      last = now();
      return task();
    });
    tail = next.catch(() => undefined);
    return next;
  };
}

type NominatimHit = {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  osm_type?: string;
  osm_id?: number | string;
  address?: Record<string, string | undefined>;
  extratags?: Record<string, string | undefined> | null;
};

/** Settlements from a Nominatim answer (featureType=settlement, addressdetails, extratags). */
export function parseTowns(hits: NominatimHit[]): TownHit[] {
  const out: TownHit[] = [];
  for (const h of hits) {
    const lat = Number(h.lat);
    const lon = Number(h.lon);
    const name = (h.name || h.display_name?.split(",")[0] || "").trim();
    const countryIso = h.address?.country_code?.toUpperCase();
    if (!name || !countryIso || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const population = Number(h.extratags?.population?.replace(/[\s,]/g, ""));
    out.push({
      name,
      lat,
      lon,
      countryIso,
      region: h.address?.state ?? h.address?.province ?? h.address?.county ?? h.address?.region ?? null,
      population: Number.isFinite(population) && population > 0 ? population : null,
      osmId: h.osm_type && h.osm_id != null ? `${h.osm_type}/${h.osm_id}` : null,
    });
  }
  return out;
}

export function createNominatim(options: {
  userAgent: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Geocoder {
  const base = options.baseUrl ?? "https://nominatim.openstreetmap.org";
  const doFetch = options.fetchImpl ?? fetch;
  const queue = spacedQueue(1100);
  return {
    name: "nominatim",
    search(query) {
      return queue(async () => {
        const params = new URLSearchParams({ q: query.text, format: "jsonv2", limit: "1", "accept-language": "en" });
        if (query.countryIso) params.set("countrycodes", query.countryIso.toLowerCase());
        if (query.near) {
          // About 60 km around the city: a preference, not a hard limit (bounded is off).
          const d = 0.6;
          const { lat, lon } = query.near;
          params.set("viewbox", [lon - d, lat + d, lon + d, lat - d].map((n) => n.toFixed(4)).join(","));
        }
        try {
          const res = await doFetch(`${base}/search?${params.toString()}`, {
            headers: { "user-agent": options.userAgent, accept: "application/json" },
            signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
          });
          if (!res.ok) return null;
          const [hit] = (await res.json()) as NominatimHit[];
          const lat = Number(hit?.lat);
          const lon = Number(hit?.lon);
          if (!hit || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
          return {
            lat,
            lon,
            address: hit.display_name?.slice(0, 300) ?? null,
            osmId: hit.osm_type && hit.osm_id != null ? `${hit.osm_type}/${hit.osm_id}` : null,
          };
        } catch {
          return null;
        }
      });
    },
    towns(text) {
      return queue(async () => {
        const params = new URLSearchParams({
          q: text,
          format: "jsonv2",
          limit: "6",
          featureType: "settlement",
          addressdetails: "1",
          extratags: "1",
          "accept-language": "en",
        });
        try {
          const res = await doFetch(`${base}/search?${params.toString()}`, {
            headers: { "user-agent": options.userAgent, accept: "application/json" },
            signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
          });
          return res.ok ? parseTowns((await res.json()) as NominatimHit[]) : [];
        } catch {
          return [];
        }
      });
    },
  };
}
