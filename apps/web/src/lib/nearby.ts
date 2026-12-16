import type { NearbyPlace, PlanBody } from "@gadaboo/contracts";
import { distanceLabel } from "@gadaboo/rules";
import type { TodayPlan } from "./today";

/**
 * "Near you now" on the Today page (docs/mindtrip-features-spec.md, feature 11): the pure parts, shared by the
 * section and its tests. The location is asked for only when someone presses the button, rounded here to about
 * 100 m before it leaves the device, and kept nowhere.
 */

export interface NearPoint {
  lat: number;
  lon: number;
  /** Where the point came from: the device, tonight's hotel, or the stop's city centre. */
  source: "device" | "hotel" | "city";
  /** The hotel's or the city's name. */
  name?: string;
}

/** 3 decimals, about 100 m. */
export const roundCoord = (n: number) => Math.round(n * 1000) / 1000;

/** How long a location the browser already has may be reused: 5 minutes. */
export const LOCATION_MAX_AGE_MS = 5 * 60_000;

const finite = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);

/** Without the device's location: tonight's hotel, else the stop's city centre, else nothing. */
export function fallbackPoint(plan: Pick<TodayPlan, "tonight">): NearPoint | null {
  const hotel = plan.tonight?.stay?.hotel;
  if (hotel && finite(hotel.lat) && finite(hotel.lon)) return { lat: roundCoord(hotel.lat), lon: roundCoord(hotel.lon), source: "hotel", name: hotel.name };
  const city = plan.tonight?.stop.city;
  if (city && finite(city.lat) && finite(city.lon)) return { lat: roundCoord(city.lat), lon: roundCoord(city.lon), source: "city", name: city.name };
  return null;
}

/** The line that says which place the list is around when it isn't the device's location. */
export function fallbackLine(point: NearPoint, why: "denied" | "unavailable"): string | null {
  if (point.source === "device") return null;
  const lead = why === "denied" ? "Location is off" : "I couldn't find your location";
  return point.source === "hotel" ? `${lead}, so this is around your hotel, ${point.name}.` : `${lead}, so this is around the centre of ${point.name}.`;
}

/** "2027-04-06T12:30", the device's local time (on the trip, the local time where you are). */
export function localAt(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The request for a point, rounded again in case a caller forgot. */
export function nearbyPath(tripId: string, point: Pick<NearPoint, "lat" | "lon">, at: string): string {
  const q = new URLSearchParams({ lat: String(roundCoord(point.lat)), lon: String(roundCoord(point.lon)), at });
  return `/trips/${encodeURIComponent(tripId)}/nearby?${q.toString()}`;
}

/** "350 m · 6 min walk". */
export const distanceText = (p: Pick<NearbyPlace, "distanceM" | "walkMin">) => `${distanceLabel(p.distanceM / 1000)} · ${p.walkMin} min walk`;

/**
 * Where "Plan now" puts a place: today's stop, on today's day of it, at the current time (to the 5 minutes). Only on
 * a trip day shown as today, for editors, and for a place in that stop's city (the plan route takes no other).
 */
export function planNowTarget(
  plan: Pick<TodayPlan, "phase" | "date" | "tonight">,
  place: { cityCode: string },
  options: { today: string; canEdit: boolean; now: Date },
): { stopId: string; body: PlanBody } | null {
  if (!options.canEdit || plan.phase !== "during" || plan.date !== options.today || !plan.tonight) return null;
  if (plan.tonight.stop.city.code !== place.cityCode) return null;
  const minutes = Math.floor((options.now.getHours() * 60 + options.now.getMinutes()) / 5) * 5;
  const startTime = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return { stopId: plan.tonight.stop.id, body: { day: plan.tonight.night, startTime } };
}

/** The question "Ask Gadaboo" fills in, with the location attached so the member sees what they would send. */
export function askText(point: NearPoint | null): string {
  const q = "What's good near me right now?";
  if (!point) return q;
  if (point.source === "hotel") return `${q} I'm near my hotel, ${point.name} (${point.lat}, ${point.lon}).`;
  if (point.source === "city") return `${q} I'm in the centre of ${point.name} (${point.lat}, ${point.lon}).`;
  return `${q} I'm at ${roundCoord(point.lat)}, ${roundCoord(point.lon)}.`;
}
