/**
 * Where a map opens, before anything is drawn on it: around the trip's stops, wherever in the world they are, or
 * the whole world when there are none yet. It used to open over East Asia, which was wrong for a trip to Europe.
 */
export type MapView =
  | { bounds: [[number, number], [number, number]]; padding: number; maxZoom: number }
  | { center: [number, number]; zoom: number };

/** The whole world, a little north of the equator where most places are. */
export const WORLD_VIEW: MapView = { center: [10, 25], zoom: 1.2 };

/** The view that frames these [lon, lat] points. */
export function initialView(points: readonly [number, number][]): MapView {
  const ok = points.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180);
  if (!ok.length) return WORLD_VIEW;
  if (ok.length === 1) return { center: ok[0]!, zoom: 5 };
  const lons = ok.map((p) => p[0]);
  const lats = ok.map((p) => p[1]);
  return {
    bounds: [
      [Math.min(...lons), Math.min(...lats)],
      [Math.max(...lons), Math.max(...lats)],
    ],
    padding: 48,
    maxZoom: 6,
  };
}
