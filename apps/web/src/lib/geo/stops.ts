import type { StopView } from "@trippr/contracts";
import type { MapStop } from "@/components/night-map";

/** A route's stops as night-map points: each stop reached by its last ticket's mode, else the planned one. */
export function mapStops(stops: StopView[]): MapStop[] {
  return stops
    .filter((s) => Number.isFinite(s.city.lat) && Number.isFinite(s.city.lon))
    .map((s) => ({ code: s.city.code, name: s.city.name, lat: s.city.lat, lon: s.city.lon, mode: s.legs.at(-1)?.mode ?? s.arriveMode }));
}
