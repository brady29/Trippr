import type { Leg, RouteView, StopStay, StopView } from "@gadaboo/contracts";
import { addDays, daysBetween, type Itinerary, type ItineraryDay, type ItineraryItem } from "@gadaboo/rules";

/**
 * "Today" on the road: one day of the current route as the group lives it.
 * Where you sleep tonight (and whether you check in or out), the tickets you
 * travel on, what's planned and when, and a look at tomorrow. Before the trip
 * it shows the first day; after, the last.
 */

export interface TodayLeg {
  leg: Leg;
  stopId: string;
  /** The city the leg takes you to. */
  cityName: string;
  bookingRef: string | null;
  seat: string | null;
}

export interface TonightStay {
  stop: StopView;
  /** 1-based night within the stop, and how many there are. */
  night: number;
  nights: number;
  /** The booked hotel, else the chosen one. */
  stay: StopStay | null;
  checkIn: boolean;
}

export interface TodayPlan {
  phase: "before" | "during" | "after";
  date: string;
  dayIndex: number | null;
  totalDays: number;
  /** Days until the trip starts (before) or since it ended (after). */
  daysAway: number;
  day: ItineraryDay | null;
  tomorrow: ItineraryDay | null;
  prevDate: string | null;
  nextDate: string | null;
  tonight: TonightStay | null;
  /** The hotel you leave today, if you change stops. */
  checkOut: { stop: StopView; stay: StopStay | null } | null;
  legs: TodayLeg[];
  plans: ItineraryItem[];
}

const pickStay = (stop: StopView) => stop.stays.find((s) => s.status === "booked") ?? stop.stays.find((s) => s.status === "chosen") ?? null;

/** Which day to show for `today`: the day itself during the trip, else the first or last. */
export function shownDate(itinerary: Pick<Itinerary, "days">, today: string): { date: string; phase: TodayPlan["phase"] } {
  const first = itinerary.days[0]?.date;
  const last = itinerary.days.at(-1)?.date;
  if (!first || !last) return { date: today, phase: "before" };
  if (today < first) return { date: first, phase: "before" };
  if (today > last) return { date: last, phase: "after" };
  return { date: today, phase: "during" };
}

export function todayPlan(
  view: Pick<RouteView, "stops">,
  itinerary: Pick<Itinerary, "days">,
  today: string,
  options: { date?: string | null; refs?: ReadonlyMap<string, { bookingRef?: string | null; seat?: string | null }> } = {},
): TodayPlan {
  const auto = shownDate(itinerary, today);
  const days = itinerary.days;
  const requested = options.date && days.some((d) => d.date === options.date) ? options.date : null;
  const date = requested ?? auto.date;
  const phase = requested ? (today < days[0]!.date ? "before" : today > days.at(-1)!.date ? "after" : "during") : auto.phase;
  const i = days.findIndex((d) => d.date === date);
  const day = i >= 0 ? days[i]! : null;
  const stopById = new Map(view.stops.map((s) => [s.id, s]));

  // A day stop (0 nights) owns its day in the itinerary, but nobody sleeps there.
  const dayStop = day?.stopId ? stopById.get(day.stopId) : undefined;
  const tonightStop = dayStop && dayStop.nights > 0 ? dayStop : undefined;
  const tonight: TonightStay | null = tonightStop
    ? {
        stop: tonightStop,
        night: daysBetween(tonightStop.arrive, date) + 1,
        nights: tonightStop.nights,
        stay: pickStay(tonightStop),
        checkIn: tonightStop.arrive === date,
      }
    : null;

  const yesterday = i > 0 ? days[i - 1]! : null;
  const leaving = yesterday?.stopId && yesterday.stopId !== day?.stopId ? stopById.get(yesterday.stopId) : undefined;

  const legs: TodayLeg[] = (day?.legs ?? []).flatMap((l) => {
    const stop = stopById.get(l.stopId);
    const leg = stop?.legs.find((x) => x.id === l.id);
    if (!stop || !leg) return [];
    const ref = options.refs?.get(l.id);
    return [{ leg, stopId: stop.id, cityName: stop.city.name, bookingRef: ref?.bookingRef ?? null, seat: ref?.seat ?? null }];
  });

  const plans = [...(day?.items ?? [])].sort((a, b) => (a.startTime ?? "99:99").localeCompare(b.startTime ?? "99:99") || a.title.localeCompare(b.title));
  const first = days[0]?.date ?? date;
  const last = days.at(-1)?.date ?? date;
  return {
    phase,
    date,
    dayIndex: day?.index ?? null,
    totalDays: days.length,
    daysAway: phase === "before" ? daysBetween(today, first) : phase === "after" ? daysBetween(last, today) : 0,
    day,
    tomorrow: i >= 0 && i + 1 < days.length ? days[i + 1]! : null,
    prevDate: i > 0 ? days[i - 1]!.date : null,
    nextDate: i >= 0 && i + 1 < days.length ? addDays(date, 1) : null,
    tonight,
    checkOut: leaving ? { stop: leaving, stay: pickStay(leaving) } : null,
    legs,
    plans,
  };
}

/** "08:05" from a leg's local time with offset ("2027-05-19T08:05+08:00"). */
export const clock = (t: string | null | undefined) => (t && /T(\d{2}:\d{2})/.test(t) ? t.match(/T(\d{2}:\d{2})/)![1]! : null);

/** "2 h 15 min" between two local times with offsets; null without both. */
export function legDuration(departAt?: string | null, arriveAt?: string | null): string | null {
  if (!departAt || !arriveAt) return null;
  const minutes = Math.round((Date.parse(arriveAt) - Date.parse(departAt)) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}
