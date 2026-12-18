"use client";

import { revealStop } from "@/lib/reveal-stop";
import type { RouteView, StopView, TravelMatrixResult } from "@gadaboo/contracts";
import { bestOrder, bestOrderByTime, editImpact, formatDuration, travelTimes, type RuleLeg, type RuleStop } from "@gadaboo/rules";
import { api } from "@/lib/api";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { GlobeIcon } from "./icons";
import { LineMap } from "./line-map";
import { Button } from "./ui";

const RouteMap = dynamic(() => import("./route-map"), {
  ssr: false,
  loading: () => <div className="h-56 animate-pulse rounded-2xl border border-line bg-paper-2" />,
});

/** The 3D globe, loaded only when someone opens it. */
const TripGlobe = dynamic(() => import("./trip-globe"), { ssr: false });

const scrollToStop = (stopId: string) => {
  revealStop(stopId);
  document.getElementById(`stop-${stopId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
};

/** The route as a map or as a line diagram, the choice remembered on this device. */
export function MapOrLine({ view, pinned }: { view: RouteView; pinned: Set<string> }) {
  const [mode, setMode] = useState<"map" | "line">("map");
  const [globe, setGlobe] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closeGlobe = () => {
    setGlobe(false);
    opener.current?.focus();
  };
  useEffect(() => {
    try {
      if (localStorage.getItem("trippr.mapView") === "line") setMode("line");
    } catch {
      // Storage blocked: the map is the default.
    }
  }, []);
  const pick = (m: "map" | "line") => {
    setMode(m);
    try {
      localStorage.setItem("trippr.mapView", m);
    } catch {
      // Not remembered, but still switches.
    }
  };
  // Replays the train along the line whenever the order changes.
  const playKey = view.stops.map((s) => s.id).join(",");
  return (
    <section className="space-y-2" aria-label="Route picture">
      <div className="flex gap-1.5">
        <div className="flex flex-1 gap-1 rounded-lg bg-paper-2 p-0.5 text-xs font-medium" role="tablist" aria-label="Show the route as">
          {(["map", "line"] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => pick(m)}
              className={`flex-1 rounded-md px-2 py-1 ${mode === m ? "bg-card text-ink shadow-sm" : "text-ink-soft hover:text-ink"}`}
              data-testid={`view-${m}`}
            >
              {m === "map" ? "Map" : "Line"}
            </button>
          ))}
        </div>
        <button
          ref={opener}
          type="button"
          onClick={() => setGlobe(true)}
          aria-haspopup="dialog"
          className="flex items-center gap-1 rounded-lg bg-paper-2 px-2.5 text-xs font-medium text-ink-soft hover:text-ink"
          title="Open the route on a 3D globe"
          data-testid="open-globe"
        >
          <GlobeIcon width={14} height={14} />
          3D
        </button>
      </div>
      {globe ? (
        <TripGlobe
          view={view}
          onClose={closeGlobe}
          onShowStop={(id) => {
            setGlobe(false);
            // Once the page can scroll again: scroll to the stop and take focus there, so Tab carries on from its card.
            requestAnimationFrame(() => {
              revealStop(id);
              const card = document.getElementById(`stop-${id}`);
              if (!card) return opener.current?.focus();
              if (!card.hasAttribute("tabindex")) card.setAttribute("tabindex", "-1");
              card.focus({ preventScroll: true });
              scrollToStop(id);
            });
          }}
        />
      ) : null}
      {mode === "map" ? (
        <RouteMap stops={view.stops} className="h-56" />
      ) : (
        <div className="rounded-2xl border border-line bg-card p-2">
          <LineMap lines={[{ stops: view.stops, color: "var(--color-ink)" }]} pinned={pinned} onStation={scrollToStop} playKey={playKey} label={`Line map of ${view.route.name}`} />
        </div>
      )}
    </section>
  );
}

const km = (n: number) => `${Math.round(n).toLocaleString("en-CA")} km`;
/** Rounded to the half hour above two hours, so a suggestion doesn't read more precise than the estimates are. */
const hours = (minutes: number) => formatDuration(minutes >= 120 ? Math.round(minutes / 30) * 30 : Math.round(minutes / 5) * 5);

type Suggestion =
  | { by: "time"; ids: string[]; minutes: number; currentMinutes: number; km: number; currentKm: number; storedLegs: number }
  | { by: "distance"; ids: string[]; km: number; currentKm: number };

/** What the suggestion saves, in words: travel time when the trip's travel data was available, else distance. */
export function savesLabel(s: Suggestion): string {
  return s.by === "time" ? `${hours(s.currentMinutes - s.minutes)} of travel` : km(s.currentKm - s.km);
}

/**
 * Suggest a better order: the order with the least door-to-door travel that
 * keeps the first stop first and moves no booking, shown as the line redrawn
 * over the old one. Times come from the trip's stored timetables where it has
 * them and estimates otherwise; without a connection it falls back to the
 * straight line. Apply reorders, with Undo.
 */
export function BetterOrder({
  view,
  rules,
  home,
  canEdit,
  onApply,
}: {
  view: RouteView;
  rules: RuleStop[];
  home: RuleLeg[];
  canEdit: boolean;
  onApply: (ids: string[], label: string) => void;
}) {
  const [result, setResult] = useState<Suggestion | "same" | null>(null);
  const [busy, setBusy] = useState(false);
  // A new route version makes an old suggestion stale.
  const version = view.route.version;
  useEffect(() => setResult(null), [version]);
  const byId = useMemo(() => new Map(view.stops.map((s) => [s.id, s])), [view.stops]);

  if (!canEdit || view.stops.length < 3) return null;

  const suggest = async () => {
    const ruleById = new Map(rules.map((r) => [r.id, r]));
    const allowed = (ids: string[]) => editImpact(view.trip.startDate, rules, ids.map((id) => ruleById.get(id)!), home).breaks.length === 0;
    const stops = view.stops.map((s) => ({ id: s.id, lat: s.city.lat, lon: s.city.lon, code: s.city.code }));
    setBusy(true);
    let matrix: TravelMatrixResult | null = null;
    try {
      const codes = [...new Set(stops.map((s) => s.code))].join(",");
      matrix = await api<TravelMatrixResult>(`/travel-matrix?codes=${encodeURIComponent(codes)}`);
    } catch {
      matrix = null; // Offline or an older API: the straight line still gives a useful answer.
    } finally {
      setBusy(false);
    }
    if (matrix) {
      const best = bestOrderByTime(stops, travelTimes(matrix.places, matrix.links), allowed);
      const saves = best.currentMinutes - best.minutes;
      setResult(saves >= 60 && saves / Math.max(1, best.currentMinutes) >= 0.03 ? { by: "time", ...best } : "same");
      return;
    }
    const best = bestOrder(stops, allowed);
    const saves = best.currentKm - best.km;
    setResult(saves >= 50 && saves / best.currentKm >= 0.03 ? { by: "distance", ...best } : "same");
  };

  const proposed: StopView[] | null = result && result !== "same" ? result.ids.map((id) => byId.get(id)!) : null;
  return (
    <section className="space-y-2.5 rounded-2xl border border-line bg-card p-4" aria-label="Suggest a better order" data-testid="better-order">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Less travel</h2>
        {!proposed ? (
          <Button size="sm" onClick={() => void suggest()} disabled={busy} data-testid="suggest-order">
            {busy ? "Working it out…" : "Suggest a better order"}
          </Button>
        ) : null}
      </div>
      {result === "same" ? (
        <p className="text-xs text-ink-soft" data-testid="order-same">
          This is already the quickest order that starts in {view.stops[0]!.city.name} and keeps every booking.
        </p>
      ) : null}
      {proposed && result && result !== "same" ? (
        <>
          <p className="text-sm">
            <span className="font-semibold text-ok" data-testid="order-saves">
              Saves about {savesLabel(result)}
            </span>{" "}
            <span className="text-ink-soft">
              {result.by === "time" ? (
                <>
                  ({hours(result.currentMinutes)} → {hours(result.minutes)} door to door; {km(result.currentKm)} → {km(result.km)}). Every booking stays put.
                </>
              ) : (
                <>
                  ({km(result.currentKm)} → {km(result.km)}, as the crow flies). Every booking stays put.
                </>
              )}
            </span>
          </p>
          {result.by === "time" ? (
            <p className="text-xs text-ink-soft" data-testid="order-basis">
              I used your trip&apos;s stored timetables for {result.storedLegs} of {result.ids.length - 1} legs and estimated the rest, including getting to
              stations and airports.
            </p>
          ) : null}
          <LineMap lines={[{ stops: proposed, color: "var(--color-accent)" }]} ghost={view.stops} playKey={result.ids.join(",")} label="The suggested order" width={320} height={360} />
          <ol className="flex flex-wrap gap-1 text-xs text-ink-soft" aria-label="Suggested order">
            {proposed.map((s, i) => (
              <li key={s.id}>
                {i ? "→ " : ""}
                {s.city.name}
              </li>
            ))}
          </ol>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onApply(result.ids, `Reordered to save about ${savesLabel(result)}`);
                setResult(null);
              }}
              data-testid="apply-order"
            >
              Use this order
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setResult(null)}>
              Keep mine
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
