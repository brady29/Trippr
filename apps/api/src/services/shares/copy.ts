import type { When } from "@gadaboo/rules";
import { addDays, daysBetween } from "@gadaboo/rules";
import { newId } from "../../ids";
import type { Repositories, StoredRoute } from "../../repositories";
import { toJson } from "../../repositories/util";

/** A fixed date or window moved by the same number of days as the trip; weekly things stay on their weekdays. */
export function shiftWhen(when: When | null | undefined, days: number): When | null {
  if (!when) return null;
  if ("on" in when) return { on: addDays(when.on, days) };
  if ("from" in when) return { from: addDays(when.from, days), to: addDays(when.to, days) };
  return when;
}

/**
 * Copy a shared route into a new trip owned by `userId`, starting on `startDate` (feature 13). It takes the stops,
 * nights and arrive modes, the planned activities (planned on the same day of each stop, with fixed dates moved to
 * fit) and the areas to stay in. It never takes tickets, hotels or bookings, votes, comments, members, expenses,
 * notes or prices: the copy starts as an unbooked plan, and its checks and estimate are worked out as for any trip.
 */
export async function copyRouteToNewTrip(
  repos: Repositories,
  source: StoredRoute,
  input: { userId: string; startDate: string; name: string },
): Promise<{ tripId: string; routeId: string }> {
  const t = source.trip;
  const { id: tripId, routeId } = await repos.trips.create(input.userId, {
    name: input.name,
    startDate: input.startDate,
    // The kind of trip, so the copy is laid out and priced as the shared page was; a day trip is home that day.
    ...(t.shape ? { shape: t.shape } : {}),
    ...(t.shape === "day" ? { latestReturn: input.startDate } : {}),
    // The group's style, so the copy's estimate starts where the shared page's did. Not their home, size or budget.
    ...(t.styleStay != null ? { styleStay: t.styleStay } : {}),
    ...(t.styleFood != null ? { styleFood: t.styleFood } : {}),
    ...(t.styleActivities != null ? { styleActivities: t.styleActivities } : {}),
    ...(t.styleFlight != null ? { styleFlight: t.styleFlight } : {}),
  });

  const stops = source.stops.map((s, order) => ({ from: s, id: newId("st"), order }));
  await repos.shares.copyStops(
    routeId,
    source.route.name,
    stops.map((s) => ({ id: s.id, order: s.order, cityCode: s.from.city.code, nights: s.from.nights, arriveMode: s.from.arriveMode })),
  );

  // Catalogue places are shared by every trip and simply join this one; the group's own ideas are copied, once each.
  const shift = daysBetween(t.startDate, input.startDate);
  const planned = stops.flatMap((s) => s.from.planned.map((p) => ({ stopId: s.id, p })));
  const catalogue = await repos.shares.catalogueIds([...new Set(planned.map((x) => x.p.id))]);
  const copies = new Map<string, { id: string; fromId: string; when: string | null }>();
  for (const { p } of planned) {
    if (catalogue.has(p.id) || copies.has(p.id)) continue;
    copies.set(p.id, { id: newId("act"), fromId: p.id, when: toJson(shiftWhen(p.when, shift)) });
  }
  await repos.shares.copyIdeas(tripId, input.userId, [...copies.values()]);
  await repos.shares.copyPlans(
    tripId,
    planned.map(({ stopId, p }) => ({
      stopId,
      activityId: copies.get(p.id)?.id ?? p.id,
      day: p.day ?? null,
      startTime: p.startTime ?? null,
      durationMin: p.durationMin ?? null,
    })),
  );

  const areaIds = await repos.shares.tripAreas(t.id, [...new Set(source.stops.map((s) => s.city.code))]);
  await repos.shares.copyAreas(
    tripId,
    input.userId,
    areaIds.map((fromId) => ({ id: newId("area"), fromId })),
  );
  return { tripId, routeId };
}
