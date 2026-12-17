import { addDays, daysBetween, longDate, shortDate } from "./dates";
import { eventFits, isFixedDate, whenLabel } from "./events";
import { computeSchedule } from "./schedule";
import { distanceKm } from "./travel";
import type { Check, CheckLevel, ChecksResult, EventCheck, RuleLeg, RulePlace, RuleStop } from "./types";
import { reentryMatters, visaSummaries } from "./visa";

const LEVEL_RANK: Record<CheckLevel, number> = { ok: 0, info: 1, warn: 2, error: 3 };

export function worstLevel(levels: Iterable<CheckLevel>): CheckLevel {
  let worst: CheckLevel = "ok";
  for (const level of levels) if (LEVEL_RANK[level] > LEVEL_RANK[worst]) worst = level;
  return worst;
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * How far a ticket's station or airport can be from the stop's city and still belong to it. Cities are served by
 * airports a long way out (Narita is 60 km from Tokyo, Kansai 75 km from Kyoto, some budget airports over 100),
 * so this is generous: it is there to catch a ticket from a different city, not a far-off terminal.
 */
const SAME_PLACE_KM = 250;

/** Whether a ticket's end is known to be somewhere other than this stop's city. Unknown positions are never "far". */
function farFrom(place: RulePlace | null | undefined, stop: RuleStop): boolean {
  if (!place || stop.lat == null || stop.lon == null) return false;
  if (!Number.isFinite(place.lat) || !Number.isFinite(place.lon) || (place.lat === 0 && place.lon === 0)) return false;
  return distanceKm(place, { lat: stop.lat, lon: stop.lon }) > SAME_PLACE_KM;
}

const placeCity = (place: RulePlace) => place.cityName || place.name;

/**
 * Every automatic check for one route: total nights, return date, visa-free
 * days per entry, number of entries, the policy end date, and fixed-date
 * events against the dates of the stop that plans them.
 */
export function runChecks<S extends RuleStop>(
  startDate: string,
  stops: readonly S[],
  home: readonly RuleLeg[] = [],
  /** The latest the group can be home, from trip setup's date range. */
  latestReturn?: string | null,
): ChecksResult<S> {
  const schedule = computeSchedule(startDate, stops);
  const checks: Check[] = [
    {
      id: "total-nights",
      kind: "total-nights",
      level: "info",
      title: plural(schedule.totalNights, "night"),
      detail: `${plural(stops.length, "stop")}, ${shortDate(startDate)} to ${shortDate(schedule.returnDate)}`,
    },
    {
      id: "return-date",
      kind: "return-date",
      level: "info",
      title: `Home ${shortDate(schedule.returnDate)}`,
      detail: `Return date ${longDate(schedule.returnDate)}`,
    },
  ];

  const visa = visaSummaries(schedule);
  for (const country of visa) {
    country.entries.forEach((entry, i) => {
      const over = entry.usedDays - country.limitDays;
      checks.push({
        id: `visa-days-${country.countryIso}-${i + 1}`,
        kind: "visa-days",
        level: entry.overLimit ? "error" : "ok",
        title: `${country.countryName} entry ${i + 1}: ${entry.usedDays} of ${country.limitDays} days${country.windowDays ? ` in ${country.windowDays}` : ""}`,
        detail:
          `${shortDate(entry.arrive)} to ${shortDate(entry.depart)} via ${entry.cities.join(", ")}` +
          (entry.overLimit ? `; ${plural(over, "day")} over the ${country.kind === "visa-free" ? "visa-free limit" : "stay the visa allows"}` : ""),
        stopId: entry.stopIds[0],
      });
      if (country.entriesUntil && entry.arrive > country.entriesUntil) {
        checks.push({
          id: `visa-policy-${country.countryIso}-${i + 1}`,
          kind: "visa-policy",
          level: "warn",
          title: `${country.countryName} visa-free policy ends before entry ${i + 1}`,
          detail: `Entries qualify until ${longDate(country.entriesUntil)}; this entry is on ${longDate(entry.arrive)}. ${country.untilNote ?? "Check whether it has been extended."}`,
          stopId: entry.stopIds[0],
        });
      }
    });
    // Coming back to a country with a long visa-free stay (Japan, Malaysia) is nothing to warn about.
    if (country.entries.length > 1 && reentryMatters(country)) {
      checks.push({
        id: `visa-entries-${country.countryIso}`,
        kind: "visa-entries",
        level: "warn",
        title: `${plural(country.entries.length, "entry", "entries")} into ${country.countryName}`,
        detail:
          country.kind === "visa-free"
            ? "Each entry is its own visa-free stay; consider merging the visits."
            : "Each entry needs its own visa unless you get a multiple-entry one; consider merging the visits.",
      });
    }
  }

  const events: EventCheck[] = [];
  for (const { stop, arrive, depart } of schedule.stops) {
    for (const activity of stop.planned ?? []) {
      if (!isFixedDate(activity.when)) continue;
      const fits = eventFits(activity.when, arrive, depart);
      const label = whenLabel(activity.when);
      events.push({
        stopId: stop.id,
        activityId: activity.id,
        title: activity.title,
        fits,
        whenLabel: label,
        stopArrive: arrive,
        stopDepart: depart,
      });
      checks.push({
        id: `event-${stop.id}-${activity.id}`,
        kind: "event",
        level: fits ? "ok" : "error",
        title: `${activity.title}: ${fits ? "fits" : "outside your dates"}`,
        detail: `${label}; you are in ${stop.cityName} ${shortDate(arrive)} to ${shortDate(depart)}`,
        stopId: stop.id,
        activityId: activity.id,
      });
    }
  }

  schedule.stops.forEach(({ stop }, i) => {
    // The tickets into a stop start where the stop before it is and end here. Reordering the stops can leave a
    // ticket behind that starts somewhere else entirely, and nothing else on the page would say so.
    const legs = stop.legs ?? [];
    const first = legs[0];
    const last = legs.at(-1);
    const before = i > 0 ? schedule.stops[i - 1]!.stop : null;
    if (first && before && farFrom(first.from, before)) {
      checks.push({
        id: `leg-place-from-${stop.id}-${first.id}`,
        kind: "leg-place",
        level: "warn",
        title: `${first.label ?? "A ticket"} into ${stop.cityName} starts in ${placeCity(first.from!)}`,
        detail: `The stop before ${stop.cityName} is ${before.cityName}. The ticket may be left over from an earlier order of stops: change it or remove it.`,
        stopId: stop.id,
        legId: first.id,
      });
    }
    if (last && farFrom(last.to, stop)) {
      checks.push({
        id: `leg-place-to-${stop.id}-${last.id}`,
        kind: "leg-place",
        level: "warn",
        title: `${last.label ?? "A ticket"} into ${stop.cityName} ends in ${placeCity(last.to!)}`,
        detail: `It should end in ${stop.cityName}. The ticket may be on the wrong stop: change it or remove it.`,
        stopId: stop.id,
        legId: last.id,
      });
    }
  });

  for (const { stop, arrive, depart } of schedule.stops) {
    // A leg into a stop departs on the arrival day, or the day before for an overnight train or flight.
    for (const leg of stop.legs ?? []) {
      const day = leg.departAt?.slice(0, 10);
      if (!day || day === arrive || day === addDays(arrive, -1)) continue;
      checks.push({
        id: `leg-day-${stop.id}-${leg.id}`,
        kind: "leg-day",
        level: "warn",
        title: `${leg.label ?? "A ticket"} into ${stop.cityName} departs ${shortDate(day)}`,
        detail: `You arrive in ${stop.cityName} on ${shortDate(arrive)}; the ticket should depart that day or the day before.`,
        stopId: stop.id,
        legId: leg.id,
      });
    }
    // A booked hotel keeps the dates it was booked for; a reorder can move the stop away from them.
    for (const stay of stop.stays ?? []) {
      if (stay.status !== "booked" || !stay.arrive || !stay.depart) continue;
      if (stay.arrive === arrive && stay.depart === depart) continue;
      checks.push({
        id: `stay-dates-${stop.id}-${stay.hotelId}`,
        kind: "stay-dates",
        level: "warn",
        title: `${stay.name} is booked for other dates`,
        detail: `Booked ${shortDate(stay.arrive)} to ${shortDate(stay.depart)}; you are now in ${stop.cityName} ${shortDate(arrive)} to ${shortDate(depart)}.`,
        stopId: stop.id,
        hotelId: stay.hotelId,
      });
    }
  }

  if (latestReturn && schedule.returnDate > latestReturn) {
    const over = daysBetween(latestReturn, schedule.returnDate);
    checks.push({
      id: "return-window",
      kind: "return-window",
      level: "error",
      title: `Home ${shortDate(schedule.returnDate)}, ${plural(over, "day")} after your latest return`,
      detail: `The trip has to end by ${shortDate(latestReturn)}.`,
    });
  }

  // The ticket home leaves on the home date: the day you leave the last stop. An overnight flight with only
  // an arrival time can land the day after.
  const homeLeg = home.find((l) => l.departAt || l.arriveAt);
  const last = schedule.stops.at(-1);
  if (homeLeg && last) {
    const dep = homeLeg.departAt?.slice(0, 10);
    const arr = homeLeg.arriveAt?.slice(0, 10);
    const ok = dep ? dep === schedule.returnDate : arr === schedule.returnDate || arr === addDays(schedule.returnDate, 1);
    if (!ok) {
      checks.push({
        id: `home-day-${homeLeg.id}`,
        kind: "home-day",
        level: "warn",
        title: `${homeLeg.label ?? "The ticket home"} ${dep ? `departs ${shortDate(dep)}` : `arrives ${shortDate(arr!)}`}`,
        detail: `You leave ${last.stop.cityName} on ${shortDate(schedule.returnDate)}; the ticket home should leave that day.`,
        legId: homeLeg.id,
      });
    }
  }

  return { schedule, visa, events, checks, level: worstLevel(checks.map((c) => c.level)) };
}
