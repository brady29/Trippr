import type { Hub, RouteView, StopView } from "@gadaboo/contracts";
import type { MapHome, MapStop } from "@/components/night-map";

/** A route's stops as night-map points: each stop reached by its last ticket's mode, else the planned one. */
export function mapStops(stops: StopView[]): MapStop[] {
  return stops
    .filter((s) => Number.isFinite(s.city.lat) && Number.isFinite(s.city.lon))
    .map((s) => ({ code: s.city.code, name: s.city.name, lat: s.city.lat, lon: s.city.lon, mode: s.legs.at(-1)?.mode ?? s.arriveMode }));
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
