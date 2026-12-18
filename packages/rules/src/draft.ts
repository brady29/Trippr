import { addDays, daysBetween } from "./dates";
import type { TripShape } from "./shape";

/** A must-do from trip setup: something on a fixed date in a city ("Aoi Matsuri, Kyoto, May 15"). */
export interface MustDo {
  cityCode: string;
  title: string;
  from: string;
  to: string;
}

export interface DraftStop {
  cityCode: string;
  nights: number;
  /** The must-dos this stop is there for. */
  mustDos: MustDo[];
}

export interface Draft {
  stops: DraftStop[];
  returnDate: string;
  /** Must-dos the draft could not fit: before the start, or after the latest return. */
  missed: MustDo[];
}

/**
 * A first route from trip setup: one stop per must-do city, in date order,
 * with nights so each stop covers its must-dos and you reach the next city the
 * day before its first one. The last stop runs to the latest return, or two
 * nights past its must-do when there is none.
 */
export function draftRoute(startDate: string, mustDos: readonly MustDo[], latestReturn?: string | null, shape?: TripShape | null): Draft {
  if (isDayTrip(startDate, latestReturn, shape)) {
    const day = draftDay(startDate, mustDos);
    return { stops: day.stops, returnDate: startDate, missed: day.missed };
  }
  const sorted = [...mustDos].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const missed = sorted.filter((m) => m.to < startDate || (latestReturn && m.from > latestReturn));
  const usable = sorted.filter((m) => !missed.includes(m));
  // Consecutive must-dos in the same city share one stop.
  const groups: { cityCode: string; from: string; to: string; mustDos: MustDo[] }[] = [];
  for (const m of usable) {
    const last = groups.at(-1);
    if (last && last.cityCode === m.cityCode) {
      last.to = m.to > last.to ? m.to : last.to;
      last.mustDos.push(m);
    } else groups.push({ cityCode: m.cityCode, from: m.from, to: m.to, mustDos: [m] });
  }
  let cursor = startDate;
  const stops: DraftStop[] = groups.map((g, i) => {
    const next = groups[i + 1];
    let depart = next ? (g.to > addDays(next.from, -1) ? g.to : addDays(next.from, -1)) : latestReturn && latestReturn > g.to ? latestReturn : addDays(g.to > cursor ? g.to : cursor, 2);
    if (depart <= cursor) depart = addDays(cursor, 1);
    const nights = daysBetween(cursor, depart);
    cursor = depart;
    return { cityCode: g.cityCode, nights, mustDos: g.mustDos };
  });
  return { stops, returnDate: cursor, missed };
}

/** The most places a day trip visits. */
export const DAY_TRIP_MAX_PLACES = 3;

/**
 * Whether to plan a trip as a day out: it is a day trip, or (for trips with no shape) it is home the day it starts.
 * A tour or a stay whose home-by date sits on its start date is not a day trip; that date is treated as unset.
 */
export function isDayTrip(startDate: string, latestReturn?: string | null, shape?: TripShape | null): boolean {
  return shape ? shape === "day" : latestReturn === startDate;
}

/**
 * A day trip's stops: the must-do places on the day first, then `more`, up to DAY_TRIP_MAX_PLACES, each with no
 * nights. Must-dos on other days, or in places there was no room for, are missed; the extra places left over are
 * dropped.
 */
export function draftDay(day: string, mustDos: readonly MustDo[], more: readonly string[] = []): { stops: DraftStop[]; missed: MustDo[]; dropped: string[] } {
  const today = mustDos.filter((m) => m.from <= day && m.to >= day);
  const codes = [...new Set([...today.map((m) => m.cityCode), ...more])];
  const kept = codes.slice(0, DAY_TRIP_MAX_PLACES);
  return {
    stops: kept.map((cityCode) => ({ cityCode, nights: 0, mustDos: today.filter((m) => m.cityCode === cityCode) })),
    missed: mustDos.filter((m) => !today.includes(m) || !kept.includes(m.cityCode)),
    dropped: codes.slice(DAY_TRIP_MAX_PLACES).filter((c) => !today.some((m) => m.cityCode === c)),
  };
}

/**
 * The day of a stop (1 is the arrival day) that a dated must-do falls on, so the itinerary shows it on that
 * day; null when it falls outside the stop.
 */
export function mustDoDay(arrive: string, nights: number, from: string): number | null {
  const day = daysBetween(arrive, from) + 1;
  return day >= 1 && day <= Math.max(nights, 1) ? day : null;
}
