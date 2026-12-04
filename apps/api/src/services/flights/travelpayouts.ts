import { ProviderAuthError, RateLimitedError, type FlightPriceProvider, type FlightQuery, type FlightQuote } from "./provider";

const BASE_URL = "https://api.travelpayouts.com/aviasales/v3/prices_for_dates";

export interface TravelpayoutsOptions {
  /** The Data API token (a secret: from the environment, never from code). */
  token: string;
  /** Minimum gap between requests; the documented limit is 600 a minute. */
  minIntervalMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  baseUrl?: string;
  timeoutMs?: number;
}

interface Offer {
  price?: unknown;
  airline?: unknown;
  transfers?: unknown;
  departure_at?: unknown;
}

const asNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** How long a fetched month is reused. The job asks for the days around a flight one by one, all in a few seconds. */
const MONTH_TTL_MS = 60 * 60 * 1000;

/**
 * Travelpayouts / Aviasales Data API: the cheapest cached price people found
 * for a route and day in the last two days or so. Not a live quote; some
 * routes and dates have none. See docs/flight-prices-provider-spike.md.
 *
 * It asks for the whole month (`departure_at=YYYY-MM`) and picks the day out of
 * the answer. Exact-day queries months ahead came back empty: on the trip's
 * routes in December 2026, every exact-day query for May and June 2027 had no
 * offers, while the month query for Tokyo to Beijing had fares on 25 days of
 * May. One request per route and month also covers every day of a flight's
 * window.
 */
export function createTravelpayouts(options: TravelpayoutsOptions): FlightPriceProvider {
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => Date.now());
  const minInterval = options.minIntervalMs ?? 250;
  let lastAt = Number.NEGATIVE_INFINITY;
  let requests = 0;
  /** The cheapest offer per day, by route and month. Failed fetches are not kept. */
  const months = new Map<string, { at: number; days: Map<string, { price: number; offer: Offer }> }>();

  async function fetchMonth(origin: string, destination: string, month: string): Promise<Map<string, { price: number; offer: Offer }>> {
    // Keep a minimum gap between requests.
    const wait = lastAt + minInterval - now();
    if (wait > 0) await sleep(wait);
    lastAt = now();
    requests++;

    const url = new URL(options.baseUrl ?? BASE_URL);
    url.searchParams.set("origin", origin);
    url.searchParams.set("destination", destination);
    url.searchParams.set("departure_at", month);
    url.searchParams.set("one_way", "true");
    url.searchParams.set("currency", "cad");
    url.searchParams.set("sorting", "price");
    url.searchParams.set("unique", "false");
    url.searchParams.set("limit", "1000");

    const res = await doFetch(url, {
      headers: { "X-Access-Token": options.token, accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
    if (res.status === 429) {
      throw new RateLimitedError("Travelpayouts rate limit reached", asNumber(res.headers.get("retry-after")));
    }
    if (res.status === 401 || res.status === 403) {
      throw new ProviderAuthError(`Travelpayouts refused the token (HTTP ${res.status})`);
    }
    if (!res.ok) throw new Error(`Travelpayouts answered HTTP ${res.status}`);

    const body = (await res.json()) as { success?: unknown; data?: unknown; currency?: unknown };
    // Never show another currency as CAD.
    if (typeof body.currency === "string" && body.currency.toLowerCase() !== "cad") {
      throw new Error(`Travelpayouts answered in ${body.currency}, not CAD`);
    }
    const days = new Map<string, { price: number; offer: Offer }>();
    if (body.success === false || !Array.isArray(body.data)) return days;
    for (const raw of body.data as Offer[]) {
      const price = asNumber(raw?.price);
      if (price == null || price <= 0) continue;
      if (typeof raw.departure_at !== "string") continue;
      const day = raw.departure_at.slice(0, 10);
      // The month filter should already hold; ignore any offer outside it.
      if (!day.startsWith(month)) continue;
      const best = days.get(day);
      if (!best || price < best.price) days.set(day, { price, offer: raw });
    }
    return days;
  }

  return {
    id: "travelpayouts",
    sample: false,
    requestsMade: () => requests,
    async quote(q: FlightQuery): Promise<FlightQuote | null> {
      const month = q.date.slice(0, 7);
      const key = `${q.origin}-${q.destination}-${month}`;
      let cached = months.get(key);
      if (!cached || now() - cached.at > MONTH_TTL_MS) {
        cached = { at: now(), days: await fetchMonth(q.origin, q.destination, month) };
        months.set(key, cached);
      }
      const best = cached.days.get(q.date);
      if (!best) return null;
      const stops = asNumber(best.offer.transfers);
      return {
        priceCad: Math.round(best.price * 100) / 100,
        airline: typeof best.offer.airline === "string" && best.offer.airline ? best.offer.airline : null,
        stops: stops == null ? null : Math.max(0, Math.round(stops)),
      };
    },
  };
}
