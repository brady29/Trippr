import { SAMPLE_DATA_NOTE, type PriceWatchView, type WatchState } from "@gadaboo/contracts";
import { watchAlert, watchAlertText } from "@gadaboo/rules";
import type { Repositories } from "../repositories";
import type { StoredWatch, WatchTarget } from "../repositories/watches";
import { buildRouteView } from "./route-view";
import type { StayPriceSource } from "./hotels/provider";
import type { Notifier } from "./notify/service";

type Log = { info?(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };

export const toWatchView = (w: StoredWatch): PriceWatchView => ({
  thresholdPct: w.thresholdPct,
  targetCad: w.targetCad,
  since: w.since,
  baselineCad: w.baselineCad,
});

/** The watch state for one leg or area as one member sees it. */
export async function watchState(
  repos: Pick<Repositories, "watches">,
  target: WatchTarget,
  id: string,
  viewerId: string,
  extra: Pick<WatchState, "defaultThresholdPct" | "priceCad" | "priceKind" | "watchable">,
): Promise<WatchState> {
  const all = await repos.watches.list(target, id);
  const mine = all.find((w) => w.userId === viewerId) ?? null;
  return {
    kind: target === "leg" ? "flight" : "stay",
    id,
    ...extra,
    mine: mine ? toWatchView(mine) : null,
    watchers: all.map((w) => ({ userId: w.userId, name: w.name || "Someone", mine: w.userId === viewerId })),
  };
}

export interface WatchCheckResult {
  /** Watches looked at. */
  checked: number;
  /** Notices that went out. */
  sent: number;
  /** Watches that got their starting price (none was known when they started). */
  baselined: number;
}

const emptyResult = (): WatchCheckResult => ({ checked: 0, sent: 0, baselined: 0 });

/** Where a flight on a trip's route is, so the notice can link to it. */
export interface LegPlace {
  tripId: string;
  routeId: string;
  /** The stop the leg arrives at, or "home" for the ticket home. */
  stopId: string;
}

/** The page a flight notice opens: the route, with the leg's price chart open. */
export const legUrl = (p: LegPlace, legId: string) =>
  `/trips/${encodeURIComponent(p.tripId)}/routes/${encodeURIComponent(p.routeId)}?leg=${encodeURIComponent(legId)}#${p.stopId === "home" ? "home-card" : `stop-${p.stopId}`}`;

/**
 * After a flight's snapshot: tell each member watching one of its legs when
 * the price fell past their threshold or under their target. A watch with no
 * starting price takes this one. Members no longer on the trip are skipped.
 * The notifier sends one notice per watch per day (its dedupe key); a price
 * no lower than the last notice's is not sent again.
 */
export async function alertFlightWatchers(options: {
  repos: Pick<Repositories, "watches" | "access">;
  notices: Notifier;
  legs: { legId: string; place: LegPlace }[];
  route: { fromName: string; toName: string };
  priceCad: number | null;
  sample: boolean;
  today: string;
  log?: Log;
}): Promise<WatchCheckResult> {
  const { repos, notices, legs, route, priceCad, sample, today, log } = options;
  const result = emptyResult();
  if (priceCad == null) return result;
  const places = new Map(legs.map((l) => [l.legId, l.place]));
  const watches = await repos.watches.forLegs(legs.map((l) => l.legId));
  for (const w of watches) {
    const place = places.get(w.id);
    if (!place) continue;
    const access = await repos.access.tripRole(place.tripId, w.userId);
    if (!access?.role) continue;
    result.checked++;
    if (w.baselineCad == null) {
      await repos.watches.setBaseline("leg", w.id, w.userId, priceCad);
      result.baselined++;
    }
    const alert = watchAlert(w, priceCad);
    if (!alert) continue;
    const what = `${route.fromName} to ${route.toName}`;
    const body = watchAlertText(what, alert, { targetCad: w.targetCad }) + (sample ? ` ${SAMPLE_DATA_NOTE}` : "");
    try {
      const sent = await notices.send(
        w.userId,
        { kind: "price_drop", tripId: place.tripId, title: `Price drop: ${what}`, body, url: legUrl(place, w.id), dedupeKey: `price_drop:leg:${w.id}` },
        { day: today },
      );
      if (sent.status === "sent" || sent.status === "duplicate") await repos.watches.markAlerted("leg", w.id, w.userId, priceCad);
      if (sent.status === "sent") result.sent++;
    } catch (error) {
      log?.warn({ legId: w.id, userId: w.userId, err: error instanceof Error ? error.message : String(error) }, "price watch notice failed");
    }
  }
  return result;
}

/**
 * The stay check: for each watch on an area, the price now (the typical price
 * from Inside Airbnb unless a hotel provider is set up) against the watch.
 * Run after the stay data loads, since the typical price changes only then.
 */
export async function checkStayWatches(options: {
  repos: Repositories;
  notices: Notifier;
  source: StayPriceSource;
  today: string;
  log?: Log;
}): Promise<WatchCheckResult> {
  const { repos, notices, source, today, log } = options;
  const result = emptyResult();
  const watches = await repos.watches.allAreas();
  const prices = new Map<string, number | null>();
  const stopFor = new Map<string, string | null>();
  for (const w of watches) {
    result.checked++;
    if (!prices.has(w.id)) prices.set(w.id, (await source.quote({ areaId: w.id, cityCode: w.cityCode }))?.priceCad ?? null);
    const priceCad = prices.get(w.id) ?? null;
    if (priceCad == null) continue;
    if (w.baselineCad == null) {
      await repos.watches.setBaseline("area", w.id, w.userId, priceCad);
      result.baselined++;
    }
    const alert = watchAlert(w, priceCad);
    if (!alert) continue;
    const key = `${w.tripId}|${w.cityCode}`;
    if (!stopFor.has(key)) stopFor.set(key, await stayLink(repos, w.tripId, w.cityCode));
    const typical = source.id === "typical";
    const what = typical ? `The typical price in ${w.areaName}` : `Stays in ${w.areaName}`;
    const body = watchAlertText(what, alert, { targetCad: w.targetCad, unit: "a night" });
    try {
      const sent = await notices.send(
        w.userId,
        {
          kind: "price_drop",
          tripId: w.tripId,
          title: `Price drop: stays in ${w.areaName}`,
          body,
          url: stopFor.get(key) ?? `/trips/${encodeURIComponent(w.tripId)}`,
          dedupeKey: `price_drop:area:${w.id}`,
        },
        { day: today },
      );
      if (sent.status === "sent" || sent.status === "duplicate") await repos.watches.markAlerted("area", w.id, w.userId, priceCad);
      if (sent.status === "sent") result.sent++;
    } catch (error) {
      log?.warn({ areaId: w.id, userId: w.userId, err: error instanceof Error ? error.message : String(error) }, "stay watch notice failed");
    }
  }
  log?.info?.(result, "stay price watches checked");
  return result;
}

/** The trip's current route, opened at the first stop in the city with its Where to stay drawer. */
async function stayLink(repos: Repositories, tripId: string, cityCode: string): Promise<string | null> {
  const ids = await repos.trips.routeIds(tripId);
  const stored = (await Promise.all(ids.map((id) => repos.routes.load(id)))).filter((r) => r !== null);
  const chosen = stored.find((r) => r.route.isCurrent) ?? stored[0];
  if (!chosen) return null;
  const view = buildRouteView(chosen, "viewer");
  const stop = view.stops.find((s) => s.city.code === cityCode);
  const base = `/trips/${encodeURIComponent(tripId)}/routes/${encodeURIComponent(chosen.route.id)}`;
  return stop ? `${base}?stay=${encodeURIComponent(stop.id)}#stop-${stop.id}` : base;
}
