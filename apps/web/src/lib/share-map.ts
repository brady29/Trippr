import { arcPath, fitProjection, landDots, nearLon, type Point } from "./geo/map";

/**
 * The route on a simple map outline for a shared trip's link preview (/t/<slug>/opengraph-image): the land as a grid
 * of dots, each stop a point and the legs as arcs. Plain numbers and SVG path strings, so it draws anywhere,
 * including inside next/og's ImageResponse, which has no canvas.
 */
export interface PreviewMap {
  dots: Point[];
  points: (Point & { name: string })[];
  paths: string[];
}

export function previewMap(stops: { name: string; lat: number; lon: number; arriveMode: string }[], width: number, height: number, spacing = 12): PreviewMap {
  const placed = stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  // Keep a route across the date line on one side of it.
  const ref = placed[0]?.lon ?? 0;
  const lonLat = placed.map((s) => ({ lon: nearLon(s.lon, ref), lat: s.lat }));
  const proj = fitProjection(lonLat, width, height, { pad: 0.12, minSpanDeg: 10 });
  const points = placed.map((s, i) => ({ ...proj.project(lonLat[i]!), name: s.name }));
  const paths = points.slice(1).map((p, i) => arcPath(points[i]!, p, placed[i + 1]!.arriveMode));
  const dots = landDots(proj, width, height, spacing).map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }));
  return { dots, points, paths };
}
