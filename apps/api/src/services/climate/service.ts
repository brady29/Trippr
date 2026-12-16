import { monthlyNormals, type ClimateMonth, type DailyWeather } from "@gadaboo/rules";
import type { Repositories } from "../../repositories";

/**
 * What each month is usually like in a city, for the route editor ("23° / 15° · rain 2 of 5 days" on a stop).
 *
 * The figures are averages of ten years of daily records from Open-Meteo's historical weather API
 * (archive-api.open-meteo.com: ERA5 reanalysis, free for non-commercial use without a key, CC BY 4.0). One request
 * per city, once: the answer is kept in the graph. A city moved on the map is looked up again.
 */

const ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
/** The ten whole years averaged. Changing them looks every city up again. */
const FROM = "2016-01-01";
const TO = "2025-12-31";
const BUDGET_MS = 8000;
const CONCURRENCY = 3;

export const CLIMATE_SOURCE = "Averages for 2016 to 2025 from Open-Meteo (ERA5 reanalysis), CC BY 4.0";

type Log = { warn(obj: unknown, msg?: string): void };

export interface ClimateDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs?: number;
}

/** The days in an archive answer; an answer in another shape gives none. */
export function parseArchive(body: unknown): DailyWeather[] {
  const daily = (body as { daily?: Record<string, unknown> })?.daily;
  const time = daily?.time;
  if (!Array.isArray(time)) return [];
  const column = (name: string) => (Array.isArray(daily?.[name]) ? (daily![name] as unknown[]) : []);
  const highs = column("temperature_2m_max");
  const lows = column("temperature_2m_min");
  const rain = column("precipitation_sum");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return time.flatMap((t, i) => (typeof t === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t) ? [{ date: t, highC: num(highs[i]), lowC: num(lows[i]), rainMm: num(rain[i]) }] : []));
}

export async function lookUpClimate(deps: ClimateDeps, lat: number, lon: number): Promise<ClimateMonth[]> {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    start_date: FROM,
    end_date: TO,
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone: "auto",
  });
  const res = await deps.fetchImpl(`${ARCHIVE}?${params}`, { headers: { "user-agent": deps.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
  if (!res.ok) throw new Error(`archive-api.open-meteo.com answered ${res.status}`);
  const months = monthlyNormals(parseArchive(await res.json()));
  if (months.length < 12) throw new Error("the weather archive gave less than a full year");
  return months;
}

/** What a city's figures were worked out for: when this changes (the pin moved, other years), they are looked up again. */
export const climateKey = (lat: number, lon: number) => `${lat.toFixed(2)},${lon.toFixed(2)}|${FROM.slice(0, 4)}-${TO.slice(0, 4)}`;

/** Looks cities up with `fetch`; without one (off) it only answers from what's kept. */
export function createClimate(deps: { repos: Repositories; fetch: typeof fetch | null; userAgent: string; log?: Log; now?: () => number }) {
  const now = deps.now ?? Date.now;
  const source: ClimateDeps | null = deps.fetch ? { fetchImpl: deps.fetch, userAgent: deps.userAgent } : null;

  /**
   * Monthly averages for the cities asked for. Ones still to look up arrive on a later request if time runs out:
   * `pending` names them, so the answer is never mistaken for a finished one (and cached as such).
   */
  async function forCities(codes: string[]): Promise<{ items: Record<string, ClimateMonth[]>; pending: string[] }> {
    const [cities, cached] = await Promise.all([deps.repos.cities.getMany(codes), deps.repos.climate.cached(codes)]);
    const out: Record<string, ClimateMonth[]> = {};
    const missing: { code: string; lat: number; lon: number }[] = [];
    for (const [code, city] of cities) {
      if (!Number.isFinite(city.lat) || !Number.isFinite(city.lon)) continue;
      const hit = cached.get(code);
      if (hit && hit.key === climateKey(city.lat, city.lon)) out[code] = hit.months;
      else missing.push({ code, lat: city.lat, lon: city.lon });
    }
    // With lookups switched off nothing more will ever arrive, so nothing is pending.
    if (!source || !missing.length) return { items: out, pending: [] };
    const wanted = missing.map((m) => m.code);

    const deadline = now() + BUDGET_MS;
    const worker = async () => {
      for (let c = missing.shift(); c; c = missing.shift()) {
        if (now() > deadline) return;
        try {
          const months = await lookUpClimate(source, c.lat, c.lon);
          out[c.code] = months;
          await deps.repos.climate.save(c.code, months, climateKey(c.lat, c.lon), new Date(now()).toISOString()).catch(() => {});
        } catch (error) {
          deps.log?.warn({ err: String(error), city: c.code }, "climate lookup failed");
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker));
    return { items: out, pending: wanted.filter((code) => !out[code]) };
  }

  return { forCities };
}

export type Climate = ReturnType<typeof createClimate>;
