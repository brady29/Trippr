/**
 * "Will it rain in the next 2 hours?" for "Near you now": Open-Meteo's forecast API (api.open-meteo.com, free for
 * non-commercial use without a key, CC BY 4.0), the same provider as the climate averages.
 *
 * Privacy: the point is rounded to 1 decimal (about 10 km) before it leaves the API, so Open-Meteo learns the area,
 * never where someone stands. Answers are kept in memory for 30 minutes per area, and nothing is logged about the
 * point. Off when NEARBY_WEATHER=off (and in tests unless they turn it on with a fake fetch).
 */

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const TTL_MS = 30 * 60_000;
/** A forecast that failed is tried again sooner. */
const FAILED_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 500;
/** Rain counts from this much in an hour, or this chance of it. */
const RAIN_MM = 0.3;
const RAIN_CHANCE = 60;

type Log = { warn(obj: unknown, msg?: string): void };

export interface WeatherDeps {
  enabled: boolean;
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs?: number;
  log?: Log;
  now?: () => number;
}

/** Rain in the current hour or the next two of a forecast answer; null when the answer isn't one. */
export function parseRainSoon(body: unknown): boolean | null {
  const hourly = (body as { hourly?: Record<string, unknown> })?.hourly;
  if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length) return null;
  const column = (name: string) => (Array.isArray(hourly[name]) ? (hourly[name] as unknown[]).slice(0, 3) : []);
  const mm = column("precipitation");
  const chance = column("precipitation_probability");
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (!mm.some((v) => n(v) !== null) && !chance.some((v) => n(v) !== null)) return null;
  return mm.some((v) => (n(v) ?? 0) >= RAIN_MM) || chance.some((v) => (n(v) ?? 0) >= RAIN_CHANCE);
}

/** The area a point is in, as sent to Open-Meteo and as the cache key. */
export const weatherArea = (lat: number, lon: number) => ({ lat: Math.round(lat * 10) / 10, lon: Math.round(lon * 10) / 10 });

export function createWeather(deps: WeatherDeps) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; ttl: number; rainSoon: boolean | null }>();

  /** Rain in the next 2 hours around a point; null when the forecast is off or didn't answer in time. */
  async function rainSoon(lat: number, lon: number): Promise<boolean | null> {
    if (!deps.enabled) return null;
    const area = weatherArea(lat, lon);
    const key = `${area.lat.toFixed(1)},${area.lon.toFixed(1)}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < hit.ttl) return hit.rainSoon;
    const params = new URLSearchParams({
      latitude: area.lat.toFixed(1),
      longitude: area.lon.toFixed(1),
      hourly: "precipitation,precipitation_probability",
      forecast_hours: "3",
      timezone: "GMT",
    });
    let value: boolean | null = null;
    let failed = false;
    try {
      const res = await deps.fetchImpl(`${FORECAST}?${params}`, {
        headers: { "user-agent": deps.userAgent, accept: "application/json" },
        signal: AbortSignal.timeout(deps.timeoutMs ?? 1500),
      });
      if (!res.ok) throw new Error(`api.open-meteo.com answered ${res.status}`);
      value = parseRainSoon(await res.json());
      failed = value === null;
    } catch (error) {
      failed = true;
      // Never the point: only what went wrong.
      deps.log?.warn({ error: error instanceof Error ? error.message.replace(/-?\d+\.\d+/g, "?") : "error" }, "nearby: the forecast didn't answer");
    }
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    // A failure is remembered briefly too, so a slow forecast doesn't slow every request.
    cache.set(key, { at: now(), ttl: failed ? FAILED_TTL_MS : TTL_MS, rainSoon: value });
    return value;
  }

  return { rainSoon };
}

export type Weather = ReturnType<typeof createWeather>;
