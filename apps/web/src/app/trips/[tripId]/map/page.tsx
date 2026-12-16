"use client";

import { hasRole, type ExploreQuery, type LibraryActivity } from "@gadaboo/contracts";
import { buildItinerary, dayDate } from "@gadaboo/rules";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { DownIcon } from "@/components/icons";
import { ShapeGlyph } from "@/components/map/glyph";
import { PinCard, scoreText } from "@/components/map/pin-card";
import { PinSheet } from "@/components/map/pin-sheet";
import type { Bounds } from "@/components/map/trip-map";
import { SavedOnMap } from "@/components/saved-places";
import { StayCellCard, StayLegend, StayToggle, useStayHeat } from "@/components/stay-heat";
import { BoardHeader, BoardStat, RequireAuth } from "@/components/shell";
import { ErrorNote, Input, Select, Spinner } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { useGraph } from "@/lib/graph";
import { ACTIVITY_TAGS, NODE_FILL, TAG_COLOR, TAG_LABEL, type ActivityTag } from "@/lib/graph-palette";
import {
  buildMapItems,
  dayOptions,
  dayScope,
  describeItem,
  EXPLORE_COLOR,
  exploreItems,
  inBounds,
  itemKind,
  MAP_LAYER_LABEL,
  MAP_LAYERS,
  parseFocus,
  resolveFocus,
  routeSegments,
  tasteTags,
  viewCircle,
  type MapItem,
  type MapLayer,
  type MapShape,
  type SheetState,
} from "@/lib/map-features";
import { useRoute, useTrip, useTripActivities } from "@/lib/queries";
import { useExplore, useSaved } from "@/lib/saved";
import type { StayFeatureProps } from "@/lib/stay-cells";

const TripMap = dynamic(() => import("@/components/map/trip-map"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse bg-paper-2" />,
});

const NO_LINES: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const NO_ITEMS: MapItem[] = [];
const PHONE = "(max-width: 767px)";

/** True on a phone-sized screen, where the pin card is a sheet along the bottom. */
function usePhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(PHONE);
    const sync = () => setPhone(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  return phone;
}

type Circle = { lat: number; lon: number; km: number };

/** Two Explore circles close enough that asking again would show the same places. */
const sameCircle = (a: Circle | null, b: Circle) =>
  Boolean(a) && Math.abs(a!.lat - b.lat) < 0.002 && Math.abs(a!.lon - b.lon) < 0.002 && Math.abs(a!.km - b.km) < 0.5;

/** The legend: each toggle shows its marker. */
const LAYER_GLYPH: Record<MapLayer, { shape: MapShape; color: string }[]> = {
  route: [{ shape: "stop", color: "" }],
  planned: [{ shape: "circle", color: TAG_COLOR.culture }],
  ideas: [{ shape: "ring", color: TAG_COLOR.culture }],
  events: [{ shape: "diamond", color: TAG_COLOR.sport }],
  hotels: [
    { shape: "square", color: NODE_FILL.hotel.paper },
    { shape: "square-outline", color: NODE_FILL.hotel.paper },
  ],
  hubs: [
    { shape: "triangle", color: NODE_FILL.station.paper },
    { shape: "plane", color: NODE_FILL.airport.paper },
  ],
  areas: [{ shape: "area", color: NODE_FILL.area.paper }],
  explore: [{ shape: "circle", color: EXPLORE_COLOR }],
};

function MapTab({ tripId }: { tripId: string }) {
  const trip = useTrip(tripId);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const routes = trip.data?.routes ?? [];
  const routeId = params.get("route") ?? routes.find((r) => r.isCurrent)?.id ?? routes[0]?.id ?? "";
  const day = params.get("day");
  const focusRaw = params.get("focus");
  const route = useRoute(routeId);
  // Wait for the route's id: asking without it loads the whole current route's graph once, only to throw it away.
  const graph = useGraph(tripId, "route", routeId || null, null, Boolean(routeId));
  const noRoutes = Boolean(trip.data) && routes.length === 0;
  const canEdit = hasRole(trip.data?.role, "editor");
  const canVote = Boolean(trip.data?.role);
  const isOwner = trip.data?.role === "owner";
  const { me } = useAuth();
  const canSave = Boolean(me) && !me?.isDemo;
  const phone = usePhone();
  // The library (votes, your vote, covers, summaries) for the pin card; the map's graph has the pins.
  const library = useTripActivities(tripId);
  const saved = useSaved(canSave);
  const savedIds = useMemo(() => new Set((saved.data?.places ?? []).map((p) => p.id)), [saved.data]);
  const taste = useMemo(() => tasteTags(me), [me]);

  const [layers, setLayers] = useState<Set<MapLayer>>(() => new Set(MAP_LAYERS));
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [fly, setFly] = useState<{ key: number; id: string } | null>(null);
  const [view, setView] = useState<Bounds | null>(null);
  const [inViewOnly, setInViewOnly] = useState(true);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [stayOn, setStayOn] = useState(false);
  const [stayCell, setStayCell] = useState<StayFeatureProps | null>(null);
  const [layersOpen, setLayersOpen] = useState(true);
  // Explore (off until asked for): the circle asked about, and the tag chips.
  const [exploreAt, setExploreAt] = useState<Circle | null>(null);
  const [exploreTags, setExploreTags] = useState<Set<string>>(() => new Set());
  const [tasteOnly, setTasteOnly] = useState(false);
  // The pin card: the whole activity under it (comments and all), and on a phone how far up its sheet is.
  const [expanded, setExpanded] = useState(false);
  const [sheet, setSheet] = useState<SheetState>("peek");
  const card = useRef<HTMLDivElement>(null);
  // Whether the controls float over the map (a wide page) or sit above it. Read from the layout itself, so this
  // can never disagree with the CSS that decides it.
  const panel = useRef<HTMLDivElement>(null);
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const floats = () => getComputedStyle(el).position === "absolute";
    setFloating(floats());
    // The layer list sits above the map on a narrow page, so start it folded there.
    if (!floats()) setLayersOpen(false);
    const watch = new ResizeObserver(() => setFloating(floats()));
    watch.observe(el.parentElement ?? el);
    return () => watch.disconnect();
  }, []);

  const setParams = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };

  const stops = useMemo(() => route.data?.stops ?? [], [route.data]);
  const itinerary = useMemo(() => (route.data ? buildItinerary(route.data.stops) : null), [route.data]);
  const days = useMemo(() => dayOptions(itinerary), [itinerary]);
  const scopeDay = useMemo(() => (itinerary && day ? dayScope(itinerary, day, graph.data) : null), [itinerary, day, graph.data]);
  const focusIds = useMemo(() => parseFocus(focusRaw), [focusRaw]);
  const focus = useMemo(() => (focusIds.length ? resolveFocus(focusIds, graph.data, stops) : null), [focusIds, graph.data, stops]);
  const { items, unplaced, approximate, truncated } = useMemo(
    () => buildMapItems(graph.data, stops, { layers, search, day: scopeDay, focus }),
    [graph.data, stops, layers, search, scopeDay, focus],
  );
  const segments = useMemo(
    () => (layers.has("route") ? routeSegments(stops, { only: scopeDay?.travelStopIds ?? null, highlight: focus?.segmentStopIds ?? null }) : NO_LINES),
    [layers, stops, scopeDay, focus],
  );
  const byId = useMemo(() => new Map((graph.data?.nodes ?? []).map((n) => [n.id, n])), [graph.data]);

  // Explore: the places around the circle asked about, without the ones already on the map.
  const exploreTagList = useMemo(() => {
    const tags = new Set(exploreTags);
    if (tasteOnly && taste) for (const t of taste) tags.add(t);
    return [...tags].sort();
  }, [exploreTags, tasteOnly, taste]);
  const exploreRequest = useMemo<ExploreQuery | null>(
    () => (exploreAt ? { ...exploreAt, ...(exploreTagList.length ? { tags: exploreTagList } : {}) } : null),
    [exploreAt, exploreTagList],
  );
  const explore = useExplore(tripId, exploreRequest);
  const shownIds = useMemo(() => new Set(items.map((i) => i.id)), [items]);
  const exploreList = useMemo(() => (exploreAt ? exploreItems(explore.data?.places ?? [], shownIds) : NO_ITEMS), [exploreAt, explore.data, shownIds]);
  const placeById = useMemo(() => {
    const out = new Map<string, LibraryActivity>();
    for (const p of explore.data?.places ?? []) out.set(p.id, p);
    for (const a of library.data ?? []) out.set(a.id, a);
    return out;
  }, [explore.data, library.data]);

  // Frame the map when the route, the day or the focus changes, once both queries are in.
  const ready = Boolean(graph.data && route.data);
  const fitPoints = useMemo<[number, number][]>(() => {
    if (focus && focus.found > 0) return focus.points;
    // The whole route: frame its stops. Framing everything on the map pulled in the airport back home, an ocean
    // away, and the trip opened as a dot on a map of the world. One day still frames all of that day, the flight
    // out included.
    const stopPins = items.filter((i) => i.type === "stop").map((i) => [i.lon, i.lat] as [number, number]);
    if (!scopeDay && stopPins.length) return stopPins;
    const pts = items.map((i) => [i.lon, i.lat] as [number, number]);
    return pts.length ? pts : stopPins;
  }, [focus, items, scopeDay]);
  // Keep the route clear of the controls when they float over the map's left side (22rem wide, plus its margin).
  const fit = ready
    ? { key: `${routeId}|${day ?? ""}|${focusRaw ?? ""}|${floating ? "wide" : "narrow"}`, points: fitPoints, padLeft: floating ? 376 : 0 }
    : null;

  const visible = useMemo(
    () => (inViewOnly && view && !unavailable ? items.filter((i) => inBounds([i.lon, i.lat], view)) : items),
    [items, inViewOnly, view, unavailable],
  );
  const visibleExplore = useMemo(
    () => (inViewOnly && view && !unavailable ? exploreList.filter((i) => inBounds([i.lon, i.lat], view)) : exploreList),
    [exploreList, inViewOnly, view, unavailable],
  );
  const selectedItem = selected ? (items.find((i) => i.id === selected) ?? exploreList.find((i) => i.id === selected)) : undefined;
  const selectedPlace = selectedItem?.type === "activity" ? (placeById.get(selectedItem.id.replace(/^act:/, "")) ?? null) : null;
  // "Explore this area" shows once the map has stopped somewhere Explore hasn't looked yet.
  const here = view && !unavailable ? viewCircle(view) : null;
  const canExploreHere = Boolean(here && ready && !noRoutes && !sameCircle(exploreAt, here!));

  useEffect(() => {
    if (!phone && selected) card.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    setExpanded(false);
    setSheet("peek");
  }, [selected, phone]);

  const pick = (id: string) => {
    setSelected(id);
    setFly({ key: Date.now(), id });
  };

  const toggle = (layer: MapLayer) =>
    setLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      return next;
    });
  const toggleTag = (tag: string) =>
    setExploreTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });

  const pointCount = items.filter((i) => i.type !== "stop").length;
  // Stay prices follow the map's viewport; before the map reports one (or when it cannot draw), the box around the route's stops.
  const stopView = useMemo<Bounds | null>(() => {
    const pins = items.filter((i) => i.type === "stop");
    if (!pins.length) return null;
    const lons = pins.map((s) => s.lon);
    const lats = pins.map((s) => s.lat);
    return [
      [Math.min(...lons) - 0.5, Math.min(...lats) - 0.5],
      [Math.max(...lons) + 0.5, Math.max(...lats) + 0.5],
    ];
  }, [items]);
  const heat = useStayHeat(tripId, stayOn, view ?? stopView);

  const cardFor = (item: MapItem, opts: { expanded: boolean; onExpand(next: boolean): void }) => (
    <PinCard
      key={item.id}
      tripId={tripId}
      routeId={routeId}
      item={item}
      node={byId.get(item.id)}
      activity={selectedPlace}
      stop={item.type === "stop" ? stops.find((s) => `stop:${s.id}` === item.id) : undefined}
      stops={stops}
      itinerary={itinerary}
      canEdit={canEdit}
      canVote={canVote}
      canSave={canSave}
      saved={selectedPlace ? savedIds.has(selectedPlace.id) : false}
      expanded={opts.expanded}
      onExpand={opts.onExpand}
      onClose={() => setSelected(null)}
    />
  );

  return (
    // The map-and-list layout needs about 1000px of page, not of window: with the menu open on a laptop the
    // floating controls covered four fifths of the map. Nothing in here is fixed to the screen, so a container is safe.
    <div className="@container">
      <div className="@[64rem]:flex @[64rem]:h-dvh @[64rem]:flex-col">
        <BoardHeader
          eyebrow={`${trip.data?.trip.name ?? "Trip"}${route.data ? ` · ${route.data.route.name}` : ""}`}
          title="Map"
          doc={["Map", trip.data?.trip.name]}
          width="max-w-none"
          meta={
            <>
              <BoardStat label="Stops" value={stops.length} />
              <BoardStat label="On the map" value={pointCount} />
              <BoardStat label="Not on the map" value={unplaced} />
              {exploreAt ? <BoardStat label="To explore" value={exploreList.length} /> : null}
            </>
          }
        />
        <main className="grid gap-3 px-4 py-4 sm:px-6 @[64rem]:min-h-0 @[64rem]:flex-1 @[64rem]:grid-cols-[minmax(0,1fr)_22rem] @[64rem]:gap-0 @[64rem]:p-0">
          <div className="relative min-w-0 space-y-3 @[64rem]:h-full @[64rem]:space-y-0">
          {/* Controls: above the map on a narrow page, floating over it on a wide one. */}
          <div ref={panel} className="space-y-2.5 rounded-xl border border-line bg-card p-3 @[64rem]:absolute @[64rem]:left-3 @[64rem]:top-3 @[64rem]:z-10 @[64rem]:max-h-[calc(100%-1.5rem)] @[64rem]:w-[22rem] @[64rem]:overflow-y-auto @[64rem]:bg-card/95 @[64rem]:shadow-xl @[64rem]:backdrop-blur">
          <div className="grid grid-cols-2 gap-2">
            <Select
              aria-label="Route"
              className="w-full"
              value={routeId}
              onChange={(e) => {
                setSelected(null);
                setParams({ route: e.target.value, day: null, focus: null });
              }}
            >
              {routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.isCurrent ? " (current)" : ""}
                </option>
              ))}
            </Select>
            <Select aria-label="Day" className="w-full" value={scopeDay ? day ?? "" : ""} onChange={(e) => setParams({ day: e.target.value || null })}>
              <option value="">All days</option>
              {days.map((d) => (
                <option key={d.date} value={d.date}>
                  {d.label} · {dayDate(d.date)}
                </option>
              ))}
            </Select>
          </div>
            <Input
              type="search"
              aria-label="Search the map"
              placeholder="Search places"
              className="w-full"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />

          <button
            type="button"
            onClick={() => setLayersOpen((o) => !o)}
            aria-expanded={layersOpen}
            className="flex w-full items-center justify-between text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-faint hover:text-ink"
          >
            Layers and key
            <DownIcon className={`h-3.5 w-3.5 transition-transform ${layersOpen ? "rotate-180" : ""}`} />
          </button>
          {layersOpen ? (
            <>
          <fieldset className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm" data-testid="map-layers">
            <legend className="sr-only">Layers</legend>
            {MAP_LAYERS.map((layer) => (
              <label key={layer} className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={layers.has(layer)} onChange={() => toggle(layer)} className="accent-accent" />
                {LAYER_GLYPH[layer].map((g) => (
                  <ShapeGlyph key={g.shape} shape={g.shape} color={g.color} n={1} className="h-3.5 w-3.5" />
                ))}
                <span>{MAP_LAYER_LABEL[layer]}</span>
              </label>
            ))}
            <StayToggle
              checked={stayOn}
              onChange={(on) => {
                setStayOn(on);
                if (!on) setStayCell(null);
              }}
            />
          </fieldset>
          <StayLegend heat={heat} enabled={stayOn} />
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-soft">
            <span>Colour is the first tag:</span>
            {[...ACTIVITY_TAGS, "other" as const].map((t) => (
              <span key={t} className="inline-flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: TAG_COLOR[t] }} />
                {TAG_LABEL[t]}
              </span>
            ))}
            <span>· size is votes · hotels filled when booked or chosen</span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-3 rounded-full border-[1.5px] border-[#B7791F]" aria-hidden />
              approximate
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: EXPLORE_COLOR }} aria-hidden />
              not in the trip yet
            </span>
          </p>
            </>
          ) : null}

          {focus ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stamp/40 bg-stamp/5 px-3 py-2 text-sm" data-testid="map-focus-bar" role="status">
              <span>
                {focus.found > 0
                  ? `Showing ${focus.found} place${focus.found === 1 ? "" : "s"} from the Gadaboo agent`
                  : "The places from the Gadaboo agent aren't on the map"}
              </span>
              <span aria-hidden>·</span>
              <button type="button" className="font-medium text-sky hover:underline" onClick={() => setParams({ focus: null })}>
                Show everything
              </button>
            </div>
          ) : null}
          {scopeDay ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft" data-testid="map-day-bar">
              <span>
                Showing {days.find((d) => d.date === scopeDay.date)?.label}, {dayDate(scopeDay.date)}
              </span>
              <button type="button" className="font-medium text-sky hover:underline" onClick={() => setParams({ day: null })}>
                All days
              </button>
            </div>
          ) : null}
          {unplaced > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="map-unplaced">
              <span>Not on the map yet: {unplaced}</span>
              <Link href={`/trips/${tripId}/library`} className="text-sky hover:underline">
                {isOwner ? "Find places in Activities" : "See them in Activities"}
              </Link>
            </div>
          ) : null}
          {approximate > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft" data-testid="map-approximate">
              <span className="inline-block h-3 w-3 shrink-0 rounded-full border-[1.5px] border-[#B7791F]" aria-hidden />
              <span>
                {approximate === 1 ? "1 place is" : `${approximate} places are`} shown near the city centre until {approximate === 1 ? "it has" : "they have"} a pin.
              </span>
              {isOwner ? (
                <Link href={`/trips/${tripId}/library`} className="text-sky hover:underline">
                  Find places
                </Link>
              ) : null}
            </div>
          ) : null}
          {exploreAt ? (
            <div className="space-y-1.5 rounded-xl border border-line bg-paper-2/60 px-2.5 py-2" data-testid="explore-bar">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <ShapeGlyph shape="circle" color={EXPLORE_COLOR} className="h-3.5 w-3.5" />
                <span role="status" data-testid="explore-status">
                  {explore.isPending
                    ? "Looking for places here…"
                    : explore.error
                      ? "I couldn't load places here."
                      : exploreList.length
                        ? `${exploreList.length} place${exploreList.length === 1 ? "" : "s"} not in the trip yet${explore.data?.truncated ? " (the best 60)" : ""}`
                        : "No other places here. Try another area or fewer tags."}
                </span>
                <button type="button" className="ml-auto text-xs font-medium text-sky hover:underline" onClick={() => setExploreAt(null)}>
                  Hide
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter places to explore">
                {ACTIVITY_TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={exploreTags.has(t)}
                    onClick={() => toggleTag(t)}
                    className={`tap rounded-full border px-2.5 py-0.5 text-xs ${exploreTags.has(t) ? "border-ink bg-ink text-paper" : "border-line bg-card text-ink-soft hover:text-ink"}`}
                  >
                    {TAG_LABEL[t]}
                  </button>
                ))}
                {taste ? (
                  <button
                    type="button"
                    aria-pressed={tasteOnly}
                    onClick={() => setTasteOnly((v) => !v)}
                    data-testid="explore-taste"
                    className={`tap rounded-full border px-2.5 py-0.5 text-xs ${tasteOnly ? "border-accent bg-accent text-on-accent" : "border-line bg-card text-ink-soft hover:text-ink"}`}
                  >
                    Matches my taste
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {graph.error ? <ErrorNote error={graph.error} /> : null}
          {route.error ? <ErrorNote error={route.error} /> : null}
          </div>

            <div
              className="relative h-[60dvh] min-h-80 min-w-0 overflow-hidden rounded-2xl border border-line bg-paper-2 @[64rem]:h-full @[64rem]:min-h-0 @[64rem]:rounded-none @[64rem]:border-0"
              role="region"
              aria-label="Map of the trip"
              data-testid="map-region"
            >
              {unavailable ? (
                <p className="p-4 text-sm text-ink-soft">{unavailable}</p>
              ) : (
                <TripMap
                  items={items}
                  explore={exploreList}
                  segments={segments}
                  selected={selected}
                  fit={fit}
                  fly={fly}
                  onSelect={setSelected}
                  onView={setView}
                  onUnavailable={setUnavailable}
                  stay={{ data: heat.features, visible: stayOn }}
                  onStayPick={setStayCell}
                />
              )}
              {canExploreHere && here ? (
                <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center @[64rem]:left-[23.5rem]">
                  <button
                    type="button"
                    className="tap pointer-events-auto rounded-full border border-line bg-card/95 px-3.5 py-1.5 text-sm font-semibold shadow-lg backdrop-blur hover:bg-card"
                    onClick={() => setExploreAt(here)}
                    data-testid="explore-here"
                  >
                    Explore this area
                  </button>
                </div>
              ) : null}
              {noRoutes ? (
                <div className="absolute inset-x-3 bottom-3 rounded-xl border border-line bg-card/95 px-3 py-2 text-sm @[64rem]:inset-x-auto @[64rem]:right-14 @[64rem]:top-3 @[64rem]:bottom-auto" data-testid="map-no-route">
                  Once your trip has a route, I&apos;ll put its stops and places here.{" "}
                  <Link href={`/trips/${tripId}`} className="font-medium text-sky hover:underline">
                    Start one on the trip home
                  </Link>
                </div>
              ) : !ready && !unavailable ? (
                <div className="absolute bottom-3 left-3 rounded-md bg-card/90 px-2 py-1 @[64rem]:bottom-auto @[64rem]:left-auto @[64rem]:right-14 @[64rem]:top-3">
                  <Spinner label="Loading the map" />
                </div>
              ) : null}
            </div>
          </div>

            <aside className="min-w-0 space-y-3 @[64rem]:h-full @[64rem]:overflow-y-auto @[64rem]:border-l @[64rem]:border-line @[64rem]:bg-paper @[64rem]:p-3">
              {stayOn && stayCell ? (
                <StayCellCard cell={stayCell} cityName={heat.data?.cities.find((c) => c.cityCode === stayCell.city)?.cityName} onClose={() => setStayCell(null)} />
              ) : null}
              <div ref={card}>{selectedItem && !phone ? cardFor(selectedItem, { expanded, onExpand: setExpanded }) : null}</div>
              {selectedItem && phone ? (
                <PinSheet state={sheet} onState={setSheet} onClose={() => setSelected(null)} label={`Details: ${selectedItem.label}`}>
                  {cardFor(selectedItem, { expanded: sheet === "full", onExpand: (next) => setSheet(next ? "full" : "peek") })}
                </PinSheet>
              ) : null}
              <section className="rounded-2xl border border-line bg-card" aria-labelledby="map-list-title">
                <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                  <h2 id="map-list-title" className="text-xs font-semibold uppercase tracking-[0.14em] text-ink-soft">
                    On the map
                  </h2>
                  <span className="text-xs text-ink-faint" data-testid="map-list-count">
                    {visible.length === items.length ? `${items.length}` : `${visible.length} of ${items.length} in view`}
                  </span>
                  {view && !unavailable && items.length ? (
                    <button type="button" className="ml-auto text-xs font-medium text-sky hover:underline" onClick={() => setInViewOnly((v) => !v)}>
                      {inViewOnly ? "List everything" : "Only what's in view"}
                    </button>
                  ) : null}
                </div>
                {truncated ? <p className="px-3 pt-2 text-xs text-ink-faint">I&apos;m showing the first 500. Search or pick a day to narrow the list.</p> : null}
                {visible.length ? (
                  <ul className="divide-y divide-line" aria-label="Places on the map" data-testid="map-list">
                    {visible.map((i) => (
                      <li key={i.id}>
                        <button
                          type="button"
                          className={`flex w-full min-w-0 items-start gap-2 px-3 py-2 text-left text-sm hover:bg-paper-2 focus-visible:bg-paper-2 ${
                            i.id === selected ? "bg-paper-2" : ""
                          }`}
                          aria-label={describeItem(i)}
                          aria-current={i.id === selected ? "true" : undefined}
                          data-testid="map-list-item"
                          data-node-id={i.id}
                          data-type={i.type}
                          data-city={i.cityCode}
                          data-focused={i.focused ? "true" : undefined}
                          data-approximate={i.approximate ? "true" : undefined}
                          onClick={() => pick(i.id)}
                        >
                          <ShapeGlyph shape={i.shape} color={i.color} n={i.n} className="mt-0.5 h-4 w-4" />
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate ${i.focused ? "font-semibold" : "font-medium"}`}>{i.label}</span>
                            <span className="block truncate text-xs text-ink-soft">
                              {itemKind(i)}
                              {i.cityName && i.layer !== "route" ? ` · ${i.cityName}` : ""}
                              {i.approximate ? " · approximate" : ""}
                              {i.votes ? ` · ${scoreText(i.votes)}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-3 py-3 text-sm text-ink-faint" data-testid="map-list-empty">
                    {noRoutes ? "No route yet." : !ready ? "Loading…" : items.length ? "Nothing in view. Zoom out or list everything." : "Nothing matches. Try a different search, day or layers."}
                  </p>
                )}
              </section>
              {exploreAt && visibleExplore.length ? (
                <section className="rounded-2xl border border-line bg-card" aria-labelledby="map-explore-title">
                  <h2 id="map-explore-title" className="border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-ink-soft">
                    Not in the trip yet
                  </h2>
                  <ul className="divide-y divide-line" aria-label="Places to explore" data-testid="explore-list">
                    {visibleExplore.map((i) => (
                      <li key={i.id}>
                        <button
                          type="button"
                          className={`flex w-full min-w-0 items-start gap-2 px-3 py-2 text-left text-sm hover:bg-paper-2 focus-visible:bg-paper-2 ${i.id === selected ? "bg-paper-2" : ""}`}
                          aria-label={describeItem(i)}
                          aria-current={i.id === selected ? "true" : undefined}
                          data-testid="explore-list-item"
                          data-node-id={i.id}
                          onClick={() => pick(i.id)}
                        >
                          <ShapeGlyph shape={i.shape} color={i.color} className="mt-0.5 h-4 w-4" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{i.label}</span>
                            <span className="block truncate text-xs text-ink-soft">
                              {i.cityName}
                              {i.tags.length ? ` · ${i.tags.map((t) => TAG_LABEL[t as ActivityTag] ?? t).join(", ")}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {canSave ? <SavedOnMap tripId={tripId} isOnMap={(id) => shownIds.has(`act:${id}`)} onShow={(id) => pick(`act:${id}`)} /> : null}
            </aside>
        </main>
      </div>
    </div>
  );
}

export default function MapPage() {
  const { tripId } = useParams<{ tripId: string }>();
  return (
    <RequireAuth>
      <Suspense fallback={<Spinner />}>
        <MapTab tripId={tripId} />
      </Suspense>
    </RequireAuth>
  );
}
