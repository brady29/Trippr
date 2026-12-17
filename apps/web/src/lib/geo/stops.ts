import type { Hub, RouteView, StopView } from "@gadaboo/contracts";
import type { MapHome, MapStop } from "@/components/night-map";

/**
 * Whether a point is a real place. A city stored without coordinates reaches the app as 0, 0 (a spot in the
 * Atlantic no stop is ever at), so that counts as missing too.
 */
export const hasPoint = (p: { lat?: number | null; lon?: number | null }): p is { lat: number; lon: number } =>
  typeof p.lat === "number" && typeof p.lon === "number" && Number.isFinite(p.lat) && Number.isFinite(p.lon) && !(p.lat === 0 && p.lon === 0);

/**
 * A point for every stop, so no stop is ever dropped from a map. A stop whose city has no coordinates sits halfway
 * between the stops either side that have them (or beside the nearest one at an end of the route), marked
 * approximate. Null only when no stop on the route has coordinates.
 */
export function stopPoints(cities: { lat?: number | null; lon?: number | null }[]): ({ lat: number; lon: number; approximate: boolean } | null)[] {
  const known = cities.map((c, i) => (hasPoint(c) ? { i, lat: c.lat, lon: c.lon } : null)).filter((k): k is { i: number; lat: number; lon: number } => k !== null);
  return cities.map((c, i) => {
    if (hasPoint(c)) return { lat: c.lat, lon: c.lon, approximate: false };
    const before = [...known].reverse().find((k) => k.i < i);
    const after = known.find((k) => k.i > i);
    if (before && after) return { lat: (before.lat + after.lat) / 2, lon: (before.lon + after.lon) / 2, approximate: true };
    const near = before ?? after;
    // Beside the nearest stop, a little to the east, so the two markers can both be tapped.
    return near ? { lat: near.lat, lon: near.lon + 0.25 * (i - near.i), approximate: true } : null;
  });
}

/** A route's stops as night-map points: each stop reached by its last ticket's mode, else the planned one. */
export function mapStops(stops: StopView[]): MapStop[] {
  const points = stopPoints(stops.map((s) => s.city));
  return stops.flatMap((s, i) => {
    const at = points[i];
    return at ? [{ code: s.city.code, name: s.city.name, lat: at.lat, lon: at.lon, mode: s.legs.at(-1)?.mode ?? s.arriveMode }] : [];
  });
}

const fromHub = (hub: Hub, mode: string): MapHome | null =>
  Number.isFinite(hub.lat) && Number.isFinite(hub.lon)
    ? { code: hub.kind === "airport" ? hub.id : (hub.code ?? undefined), name: hub.cityName || hub.name, lat: hub.lat, lon: hub.lon, mode }
    : null;

/**
 * Where the trip starts from, read off the tickets, for the map's opening
 * scene: where the first ticket into the first stop leaves from, or else
 * where the last ticket home lands. Null when neither exists yet.
 */
export function mapHome(view: Pick<RouteView, "stops" | "homeLegs">): MapHome | null {
  const first = view.stops[0];
  const out = first?.legs[0];
  if (first && out && out.from.cityCode !== first.city.code) return fromHub(out.from, out.mode);
  const last = view.stops.at(-1);
  const back = view.homeLegs.at(-1);
  if (last && back && back.to.cityCode !== last.city.code) return fromHub(back.to, back.mode);
  return null;
}
