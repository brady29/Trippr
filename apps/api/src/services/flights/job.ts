import type { FlightDrop, FlightWindowDay } from "@gadaboo/contracts";
import { addDays, daysBetween, windowDates } from "@gadaboo/rules";
import type { Config } from "../../config";
import type { GraphClient } from "../../db/graph";
import { createRepositories, type Repositories } from "../../repositories";
import { buildRouteView } from "../route-view";
import { flightHops, hopRouteKey, type FlightHop, type FlightPrices } from "./service";
import { ProviderAuthError, RateLimitedError } from "./provider";
import type { Notifier } from "../notify/service";
import { alertFlightWatchers, type LegPlace } from "../watches";

/** Providers cache fares only so far ahead; a flight further out than this is looked at later. */
export const MAX_DAYS_AHEAD = 330;

type Logger = { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };

export interface SnapshotJobOptions {
  config: Config;
  db: GraphClient;
  flights: FlightPrices;
  /** Today (UTC), YYYY-MM-DD. */
  today: string;
  log?: Logger;
  /** Plan the run and report it without calling the provider or writing anything. */
  dryRun?: boolean;
  /** Take a snapshot even when one already exists for today (it uses the request budget again). */
  force?: boolean;
  /** Sends price-drop notices to members watching a flight; without it, watches are not checked. */
  notices?: Notifier;
}

export type SnapshotJobStatus = "disabled" | "not_configured" | "done" | "budget_exhausted" | "rate_limited" | "auth_failed";

export interface SnapshotJobResult {
  status: SnapshotJobStatus;
  /** Flights found on the current routes of all trips (a flight shared by two trips counts once). */
  flights: number;
  /** Snapshots written today. */
  written: number;
  /** Already snapshotted today (the job is idempotent per route and day). */
  skipped: number;
  /** Written, but the provider had no price for the planned date or any day within three days of it. */
  noPrice: number;
  /** Written with a nearby day's price, because the planned date had none. */
  nearby: number;
  requests: number;
  /** What a dry run would have asked for. */
  planned: number;
  drops: (FlightDrop & { origin: string; destination: string; departDate: string })[];
  legsUpdated: number;
  /** Price watches looked at, and the notices that went out. */
  watches: { checked: number; sent: number };
}

/** One distinct flight and the legs on trips' current routes that take it. */
export interface CollectedHop {
  hop: FlightHop;
  legIds: string[];
  /** Where each of those legs is, for price watch notices. */
  legs: { legId: string; place: LegPlace }[];
}

/**
 * The distinct flights on every trip's current route, nearest departure
 * first: the flight out from home, the flights between stops and the ticket
 * home.
 */
export async function collectHops(repos: Repositories, today: string): Promise<CollectedHop[]> {
  const routes = await repos.flights.listRoutes();
  const current = new Map<string, string>();
  // The current route of each trip; a trip with none marked uses its first.
  for (const r of routes) {
    if (r.isCurrent || !current.has(r.tripId)) current.set(r.tripId, r.routeId);
  }
  const byKey = new Map<string, CollectedHop>();
  for (const [tripId, routeId] of current) {
    const stored = await repos.routes.load(routeId);
    if (!stored) continue;
    for (const hop of flightHops(buildRouteView(stored, "viewer"))) {
      if (hop.departDate < today || daysBetween(today, hop.departDate) > MAX_DAYS_AHEAD) continue;
      const key = `${hop.origin}-${hop.destination}-${hop.departDate}`;
      const leg = { legId: hop.legId, place: { tripId, routeId, stopId: hop.stopId } };
      const found = byKey.get(key);
      if (found) {
        found.legIds.push(hop.legId);
        found.legs.push(leg);
      } else byKey.set(key, { hop, legIds: [hop.legId], legs: [leg] });
    }
  }
  return [...byKey.values()].sort((a, b) => a.hop.departDate.localeCompare(b.hop.departDate) || a.hop.origin.localeCompare(b.hop.origin));
}

/**
 * The daily snapshot. Does nothing until the feature is on and a provider is
 * configured (an API key, or demo mode). For each flight on a current route,
 * asks the provider for the planned date and the days around it, stores one
 * snapshot per route and day (so a re-run costs nothing) and stops when the
 * day's request budget or the provider's rate limit is reached. A flight with
 * no fare on its planned date is tracked by the cheapest fare within three
 * days of it; the snapshot records which day that was.
 */
export async function runSnapshotJob({ config, db, flights, today, log, dryRun = false, force = false, notices }: SnapshotJobOptions): Promise<SnapshotJobResult> {
  const result: SnapshotJobResult = { status: "done", flights: 0, written: 0, skipped: 0, noPrice: 0, nearby: 0, requests: 0, planned: 0, drops: [], legsUpdated: 0, watches: { checked: 0, sent: 0 } };
  if (!config.FLIGHT_PRICES_ENABLED) return { ...result, status: "disabled" };
  const provider = flights.provider;
  if (!provider) return { ...result, status: "not_configured" };

  const repos = createRepositories(db);
  const hops = await collectHops(repos, today);
  result.flights = hops.length;
  const runId = `${provider.id}:${today}`;
  const used = await repos.flights.requestsToday(runId);
  let remaining = Math.max(0, config.FLIGHT_PRICES_DAILY_BUDGET - used);

  for (const { hop, legIds, legs } of hops) {
    if (!force && (await repos.flights.hasSnapshot(hopRouteKey(provider.id, hop), today))) {
      result.skipped++;
      continue;
    }
    // Days in the window that are still ahead of us.
    const dates = windowDates(hop.departDate, config.FLIGHT_PRICES_WINDOW_DAYS).filter((d) => d >= today);
    if (dryRun) {
      result.planned += dates.length;
      continue;
    }
    if (dates.length > remaining) {
      result.status = "budget_exhausted";
      log?.warn({ remaining, needed: dates.length }, "flight price request budget used up for today");
      break;
    }

    const window: FlightWindowDay[] = [];
    const sentBefore = provider.requestsMade?.();
    let calls = 0;
    let stop: SnapshotJobStatus | null = null;
    try {
      for (const date of dates) {
        calls++;
        const quote = await provider.quote({ origin: hop.origin, destination: hop.destination, date, asOf: today });
        window.push({ date, priceCad: quote?.priceCad ?? null, airline: quote?.airline ?? null, stops: quote?.stops ?? null });
      }
    } catch (error) {
      if (error instanceof RateLimitedError) stop = "rate_limited";
      else if (error instanceof ProviderAuthError) stop = "auth_failed";
      else {
        // One flight failing (a timeout, a bad answer) must not stop the others; it is tried again tomorrow.
        log?.warn({ origin: hop.origin, destination: hop.destination, err: error instanceof Error ? error.message : String(error) }, "flight price request failed");
      }
    }
    const made = sentBefore === undefined ? calls : (provider.requestsMade?.() ?? sentBefore) - sentBefore;
    remaining -= made;
    result.requests += made;
    await repos.flights.addRequests(runId, provider.id, today, made);
    if (stop) {
      result.status = stop;
      log?.warn({ status: stop }, "flight price job stopped");
      break;
    }
    if (window.length < dates.length) continue; // failed part-way: leave no half snapshot

    const { drop, priceCad, priceDate } = await flights.recordSnapshot(hop, today, window);
    result.written++;
    if (priceCad == null) result.noPrice++;
    else if (priceDate) result.nearby++;
    if (drop) result.drops.push({ ...drop, origin: hop.origin, destination: hop.destination, departDate: hop.departDate });
    // Real prices go on flights still at "idea" (never a booked or hand-typed price). Sample prices never do.
    // A nearby day's price goes on too: the leg shows it as an estimate from recent searches, not as a quote.
    if (!provider.sample && priceCad != null) {
      for (const legId of legIds) {
        if (await repos.flights.setLegPrice(legId, priceCad, today, provider.id)) result.legsUpdated++;
      }
    }
    if (notices) {
      const watched = await alertFlightWatchers({
        repos,
        notices,
        legs,
        route: { fromName: hop.fromName, toName: hop.toName },
        priceCad,
        sample: provider.sample,
        today,
        ...(log ? { log } : {}),
      });
      result.watches.checked += watched.checked;
      result.watches.sent += watched.sent;
    }
  }
  log?.info({ ...result, drops: result.drops.length }, "flight price job finished");
  return result;
}

export interface DemoSeedResult {
  flights: number;
  snapshots: number;
}

/**
 * Sample history for the demo: invented daily snapshots for each flight on a
 * current route, going back `days` days. Only for the demo provider, so real
 * prices and invented ones can never mix.
 */
export async function seedDemoHistory({
  config,
  db,
  flights,
  today,
  days = 45,
}: Pick<SnapshotJobOptions, "config" | "db" | "flights" | "today"> & { days?: number }): Promise<DemoSeedResult> {
  const provider = flights.provider;
  if (!provider?.sample) throw new Error("Demo history needs FLIGHT_PRICES_PROVIDER=demo");
  const repos = createRepositories(db);
  const hops = await collectHops(repos, today);
  let snapshots = 0;
  for (const { hop } of hops) {
    for (let back = days; back >= 0; back--) {
      const asOf = addDays(today, -back);
      if (asOf > hop.departDate) continue;
      const dates = windowDates(hop.departDate, config.FLIGHT_PRICES_WINDOW_DAYS).filter((d) => d >= asOf);
      const window: FlightWindowDay[] = [];
      for (const date of dates) {
        const quote = await provider.quote({ origin: hop.origin, destination: hop.destination, date, asOf });
        window.push({ date, priceCad: quote?.priceCad ?? null, airline: quote?.airline ?? null, stops: quote?.stops ?? null });
      }
      await flights.recordSnapshot(hop, asOf, window);
      snapshots++;
    }
  }
  return { flights: hops.length, snapshots };
}
