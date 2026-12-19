/**
 * Shared MapLibre setup for the route editor's map and the Map tab: the
 * basemap style, map creation, the route line layers (solid trains, dashed
 * arcs for flights, dotted boats and roads) and numbered stop markers.
 * Only import from components loaded with next/dynamic (ssr: false).
 */
import maplibregl, { type LngLatLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { initialView } from "@/lib/map-view";

export const MAP_STYLE = process.env.NEXT_PUBLIC_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/positron";
/**
 * The basemap at night: a pale map in a dark page was the brightest thing on the screen. A deployment that sets
 * its own day style and no night one keeps its style at night.
 */
export const MAP_STYLE_NIGHT =
  process.env.NEXT_PUBLIC_MAP_STYLE_NIGHT ?? (process.env.NEXT_PUBLIC_MAP_STYLE ? MAP_STYLE : "https://tiles.openfreemap.org/styles/dark");

export const mapStyle = (night: boolean) => (night ? MAP_STYLE_NIGHT : MAP_STYLE);

/** A theme colour as the page has it now, so a line on the map is the colour of its key beside the map. */
const token = (name: string, fallback: string) =>
  (typeof document === "undefined" ? "" : getComputedStyle(document.documentElement).getPropertyValue(name).trim()) || fallback;

/** What is drawn over the basemap, for a pale map and a dark one. */
export interface MapInk {
  rail: string;
  flight: string;
  other: string;
  /** Text drawn on the map, and the edge that keeps it readable over anything. */
  label: string;
  halo: string;
  /** The ring round whatever is selected. */
  selected: string;
  /** The wide band under the leg in focus: the pass's orange, which no leg is drawn in, and deep enough to show on the pale map. */
  focus: string;
}

export function mapInk(night: boolean): MapInk {
  return {
    rail: token("--color-rail", night ? "#5cc28e" : "#1a7052"),
    flight: token("--color-sky", night ? "#8cb8ff" : "#1f5fbf"),
    other: night ? "#e9c46a" : "#8f5200",
    label: night ? "#eef0f5" : "#0a0a0a",
    halo: night ? "#0d1220" : "#ffffff",
    // White at night: no route line is white, so the ring round the chosen stop stands out on a sky flight arc.
    selected: night ? "#ffffff" : "#0a0a0a",
    focus: night ? "#f7941d" : "#e8820a",
  };
}

/** A font the OpenFreeMap glyph server has; a missing font fails the source's tiles. */
export const MAP_FONT = ["Noto Sans Regular"];

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") ?? c.getContext("webgl"));
  } catch {
    return false;
  }
}

/**
 * A map with zoom buttons, opening around `points` ([lon, lat], the trip's stops) so it starts where the trip is,
 * or on the whole world when there are none; scroll-zoom needs ctrl/cmd so the page still scrolls.
 */
export function createMap(container: HTMLElement, opts: { points?: [number, number][]; night?: boolean } = {}): maplibregl.Map {
  const view = initialView(opts.points ?? []);
  const m = new maplibregl.Map({
    container,
    style: mapStyle(opts.night ?? false),
    ...("bounds" in view ? { bounds: view.bounds, fitBoundsOptions: { padding: view.padding, maxZoom: view.maxZoom } } : { center: view.center, zoom: view.zoom }),
    attributionControl: { compact: true },
    cooperativeGestures: true,
  });
  m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  return m;
}

export const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

/** Adds the "route" source and its rail, flight and other line layers. */
export function addRouteLayers(m: maplibregl.Map, source = "route", night = false) {
  const ink = mapInk(night);
  m.addSource(source, { type: "geojson", data: EMPTY });
  m.addLayer({
    id: `${source}-rail`,
    type: "line",
    source,
    filter: ["==", ["get", "kind"], "rail"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ink.rail, "line-width": 3.5 },
  });
  m.addLayer({
    id: `${source}-flight`,
    type: "line",
    source,
    filter: ["==", ["get", "kind"], "flight"],
    layout: { "line-cap": "butt" },
    paint: { "line-color": ink.flight, "line-width": 2.25, "line-dasharray": [3, 2] },
  });
  m.addLayer({
    id: `${source}-other`,
    type: "line",
    source,
    filter: ["==", ["get", "kind"], "other"],
    layout: { "line-cap": "round" },
    paint: { "line-color": ink.other, "line-width": 2.5, "line-dasharray": [0.4, 1.6] },
  });
}

/** A numbered stop marker; a button so it can be reached with the keyboard. */
export function stopMarker(
  m: maplibregl.Map,
  stop: { n: number; name: string; code?: string; lat: number; lon: number },
  onClick: () => void,
  highlighted = false,
): maplibregl.Marker {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `grid h-5 w-5 place-items-center rounded-full bg-[#0a0a0a] font-mono text-[10px] font-semibold text-white shadow ring-2 ${
    highlighted ? "ring-[#f7941d]" : "ring-white"
  }`;
  el.textContent = String(stop.n);
  el.title = stop.code ? `${stop.n}. ${stop.name} (${stop.code})` : `${stop.n}. ${stop.name}`;
  el.setAttribute("aria-label", `Stop ${stop.n}: ${stop.name}`);
  el.onclick = onClick;
  return new maplibregl.Marker({ element: el }).setLngLat([stop.lon, stop.lat] as LngLatLike).addTo(m);
}

/** Frames the points; a single point gets a sensible zoom instead of the max. */
export function fitTo(m: maplibregl.Map, points: [number, number][], opts: { padding?: number | maplibregl.PaddingOptions; maxZoom?: number } = {}) {
  if (!points.length) return;
  const duration = reducedMotion() ? 0 : 600;
  if (points.length === 1) {
    m.easeTo({ center: points[0]!, zoom: Math.min(opts.maxZoom ?? 13, 13), duration });
    return;
  }
  const bounds = new maplibregl.LngLatBounds();
  points.forEach((p) => bounds.extend(p));
  m.fitBounds(bounds, { padding: opts.padding ?? 48, maxZoom: opts.maxZoom ?? 6, duration });
}
