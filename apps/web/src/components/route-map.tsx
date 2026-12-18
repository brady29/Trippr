"use client";

import { revealStop } from "@/lib/reveal-stop";
import type { StopView } from "@gadaboo/contracts";
import type maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { routeSegments } from "@/lib/map-features";
import { useNight } from "@/lib/use-night";
import { addRouteLayers, createMap, fitTo, mapInk, stopMarker } from "./map/base";

/**
 * The route on a real map: solid lines for trains, dashed arcs for flights,
 * dotted lines for boats and roads. Markers jump to the matching stop card.
 */
export default function RouteMap({ stops, className = "h-64 sm:h-80" }: { stops: StopView[]; className?: string }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const [loaded, setLoaded] = useState(false);
  // A dark basemap at night. The basemap is the map's style, so switching theme starts the map again.
  const night = useNight();

  // Where the map first opens: the stops as they were when it was made (the effect below follows changes).
  const firstPoints = useRef<[number, number][]>([]);
  firstPoints.current = stops.map((s) => [s.city.lon, s.city.lat]);

  useEffect(() => {
    if (!container.current) return;
    const m = createMap(container.current, { night, points: firstPoints.current });
    m.on("load", () => {
      addRouteLayers(m, "route", night);
      setLoaded(true);
    });
    map.current = m;
    return () => {
      markers.current.forEach((mk) => mk.remove());
      markers.current = [];
      m.remove();
      map.current = null;
      setLoaded(false);
    };
  }, [night]);

  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    (m.getSource("route") as GeoJSONSource | undefined)?.setData(routeSegments(stops));
    markers.current.forEach((mk) => mk.remove());
    markers.current = stops.map((s, i) =>
      stopMarker(m, { n: i + 1, name: s.city.name, code: s.city.code, lat: s.city.lat, lon: s.city.lon }, () => {
        revealStop(s.id);
        document.getElementById(`stop-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }),
    );
    fitTo(
      m,
      stops.map((s) => [s.city.lon, s.city.lat]),
      { padding: 48, maxZoom: 6 },
    );
  }, [stops, loaded]);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-line bg-paper-2">
      <div ref={container} className={`w-full ${className}`} role="region" aria-label="Map of the route" />
      <div className="pointer-events-none absolute bottom-2 left-2 flex gap-3 rounded-md bg-card/90 px-2 py-1 text-[11px] text-ink-soft">
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-5 bg-rail" /> train
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block w-5 border-t-2 border-dashed border-sky" /> flight
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block w-5 border-t-2 border-dotted" style={{ borderColor: mapInk(night).other }} /> boat / road
        </span>
      </div>
    </div>
  );
}
