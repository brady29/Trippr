import type { Leg, RouteView, StopView } from "@gadaboo/contracts";
import { distanceKm, toVec } from "./globe";

/** One point the 3D trip view flies through: home as the trip sets off, a stop, or home again at the end. */
export type PathPoint =
  | {
      kind: "home";
      at: "start" | "end";
      code: string;
      name: string;
      lon: number;
      lat: number;
      date: string | null;
      legs: Leg[];
    }
  | {
      kind: "stop";
      code: string;
      name: string;
      lon: number;
      lat: number;
      stop: StopView;
      number: number;
      legs: Leg[];
    };

/** The trip as the globe draws it: the points in order, and for each leg into a point its mode and whether it's booked. */
export type TripPath = {
  points: PathPoint[];
  /** For points[i] (i ≥ 1), how the leg into it travels; points[0] has none. */
  modes: (string | undefined)[];
  /** For points[i] (i ≥ 1), true when every ticket of the leg into it is booked. */
  booked: boolean[];
  /** Length of each leg, as the crow flies: legKm[i] is the leg into points[i + 1]. */
  legKm: number[];
};

const MODE_NAMES: Record<string, string> = {
  flight: "Flight",
  hsr: "High-speed rail",
  train: "Train",
  maglev: "Maglev",
  road: "Road",
  boat: "Boat",
};
export const modeName = (mode: string | undefined) => MODE_NAMES[mode ?? "flight"] ?? "Flight";

/** The mode a leg is drawn in: a flight if any ticket flies, else rail if any ticket rides it, else the first ticket's. */
export function legMode(legs: readonly Leg[], fallback: string | undefined): string | undefined {
  if (!legs.length) return fallback;
  if (legs.some((l) => l.mode === "flight")) return "flight";
  const rail = legs.find((l) => l.mode === "hsr" || l.mode === "maglev" || l.mode === "train");
  return rail?.mode ?? legs[0]!.mode;
}

const isBooked = (legs: readonly Leg[]) => legs.length > 0 && legs.every((l) => l.status === "booked");

/** A short code for home: the picked city's code, or the first letters of its name. */
const homeCode = (code: string | null | undefined, name: string) => (code ?? name.replace(/[^A-Za-z]/g, "").slice(0, 3)).toUpperCase() || "HOM";

/**
 * The route as a path round the globe. Home comes first and last when the trip knows where home is: from the place
 * picked in trip setup, or else from the first ticket's departure and the last ticket home's arrival.
 */
export function tripPath(view: Pick<RouteView, "trip" | "stops" | "homeLegs" | "checks">): TripPath {
  const { trip, stops, homeLegs } = view;
  const firstLeg = stops[0]?.legs[0];
  const lastHome = homeLegs[homeLegs.length - 1];
  // Where home is, and what it's called, from one place: the trip's saved home, or else the hub of the first ticket out
  // (or the last one back). A saved city name never labels a ticket's airport in another city.
  const saved = trip.homeLat != null && trip.homeLon != null;
  const hub = saved ? null : (firstLeg?.from ?? lastHome?.to ?? null);
  const start = saved ? { lat: trip.homeLat!, lon: trip.homeLon! } : hub ? { lat: hub.lat, lon: hub.lon } : null;
  const name = (saved ? trip.homeCity : (hub?.cityName ?? hub?.name)) ?? trip.homeCity ?? "Home";
  const code = homeCode(saved ? trip.homeCityCode : (hub?.cityCode ?? hub?.code), name);

  const points: PathPoint[] = [];
  if (start)
    points.push({
      kind: "home",
      at: "start",
      code,
      name,
      ...start,
      // The day the first ticket leaves, where there is one; else the trip's start.
      date: firstLeg?.departAt?.slice(0, 10) ?? trip.startDate ?? null,
      legs: [],
    });
  stops.forEach((stop, i) =>
    points.push({
      kind: "stop",
      code: stop.city.code,
      name: stop.city.name,
      lon: stop.city.lon,
      lat: stop.city.lat,
      stop,
      number: i + 1,
      legs: stop.legs,
    }),
  );
  if (start && stops.length)
    points.push({
      kind: "home",
      at: "end",
      code,
      name,
      ...start,
      date: view.checks.returnDate ?? null,
      legs: homeLegs,
    });

  const modes = points.map((p, i) => (i === 0 ? undefined : legMode(p.legs, p.kind === "stop" ? p.stop.arriveMode : "flight")));
  const booked = points.map((p, i) => i > 0 && isBooked(p.legs));
  const vecs = points.map((p) => toVec(p.lon, p.lat));
  const legKm = vecs.slice(1).map((v, i) => distanceKm(vecs[i]!, v));
  return { points, modes, booked, legKm };
}
