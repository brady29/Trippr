"use client";

import type { NearbyPlace, NearbyResponse } from "@gadaboo/contracts";
import dynamic from "next/dynamic";
import { useCallback, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  askText,
  distanceText,
  fallbackLine,
  fallbackPoint,
  LOCATION_MAX_AGE_MS,
  localAt,
  nearbyPath,
  planNowTarget,
  roundCoord,
  type NearPoint,
} from "@/lib/nearby";
import { usePlanDay } from "@/lib/route-save";
import type { TodayPlan } from "@/lib/today";
import { ChatIcon, PinIcon } from "./icons";
import { Photo } from "./photo";
import { useToast } from "./toast";
import { Button, ErrorNote, Spinner } from "./ui";

const AssistantPanel = dynamic(() => import("./assistant-panel"), { ssr: false });

type Located = { point: NearPoint; why: "denied" | "unavailable" | null };

/** The device's location once, rounded to about 100 m; the reason when there is none. */
function locate(): Promise<{ lat: number; lon: number } | "denied" | "unavailable"> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve("unavailable");
  return new Promise((resolve) =>
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: roundCoord(pos.coords.latitude), lon: roundCoord(pos.coords.longitude) }),
      (err) => resolve(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable"),
      { maximumAge: LOCATION_MAX_AGE_MS, timeout: 10_000, enableHighAccuracy: false },
    ),
  );
}

/**
 * "Near you now" on the Today page: what's worth walking to right now. The location is asked for only when the button
 * is pressed, and lives in this component's state only (never in the query cache, which is saved for offline use).
 */
export function NearYouNow({
  tripId,
  routeId,
  plan,
  today,
  canEdit,
}: {
  tripId: string;
  routeId: string;
  plan: TodayPlan;
  today: string;
  canEdit: boolean;
}) {
  const toast = useToast();
  const planDay = usePlanDay(routeId);
  const [located, setLocated] = useState<Located | null>(null);
  const [result, setResult] = useState<NearbyResponse | null>(null);
  const [busy, setBusy] = useState<"locating" | "loading" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [planned, setPlanned] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const askButton = useRef<HTMLButtonElement>(null);

  const show = async () => {
    setError(null);
    setBusy("locating");
    const found = await locate();
    let next: Located | null;
    if (typeof found === "object") next = { point: { ...found, source: "device" }, why: null };
    else {
      const fallback = fallbackPoint(plan);
      next = fallback ? { point: fallback, why: found } : null;
    }
    setLocated(next);
    if (!next) {
      setBusy(null);
      setResult(null);
      setError(new Error("I couldn't find your location, and there's no hotel or city for today to look around instead."));
      return;
    }
    setBusy("loading");
    try {
      setResult(await api<NearbyResponse>(nearbyPath(tripId, next.point, localAt(new Date()))));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const planNow = (p: NearbyPlace) => {
    const target = planNowTarget(plan, p.activity, { today, canEdit, now: new Date() });
    if (!target) return;
    planDay.mutate(
      { stopId: target.stopId, activityId: p.activity.id, body: target.body },
      {
        onSuccess: () => {
          setPlanned((s) => new Set(s).add(p.activity.id));
          toast(`Planned ${p.activity.title} for ${target.body.startTime} today.`, "ok");
        },
      },
    );
  };

  const closeAsk = useCallback(() => {
    setAsking(false);
    requestAnimationFrame(() => askButton.current?.focus());
  }, []);

  const note = located?.why ? fallbackLine(located.point, located.why) : null;

  return (
    <section className="ticket p-4 sm:p-5" aria-label="Near you now" data-testid="today-nearby">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Near you now</h2>
        <Button size="sm" variant={result ? "ghost" : "primary"} onClick={() => void show()} disabled={busy !== null} data-testid="nearby-show">
          <PinIcon className="h-3.5 w-3.5" />
          {result ? "Look again" : "Show what's near me"}
        </Button>
      </div>
      {!located && !busy && !error ? <p className="text-sm text-ink-soft">Places worth a walk from where you are, open now. Your location stays on this device until you press the button, and isn&apos;t saved.</p> : null}
      {busy ? <Spinner label={busy === "locating" ? "Finding where you are" : "Looking nearby"} /> : null}
      {note ? (
        <p className="mb-3 text-xs text-ink-soft" data-testid="nearby-fallback">
          {note}
        </p>
      ) : null}
      {error ? <ErrorNote error={error} /> : null}
      {result && !busy ? (
        result.places.length ? (
          <>
            {result.radiusKm > 1.5 ? <p className="mb-3 text-xs text-ink-soft">Not much within 1.5 km, so this looks up to {result.radiusKm} km away.</p> : null}
            <ol className="space-y-3">
              {result.places.map((p) => {
                const target = planNowTarget(plan, p.activity, { today, canEdit, now: new Date() });
                const isPlanned = planned.has(p.activity.id);
                const [go, alt] = p.go;
                return (
                  <li key={p.activity.id} className="flex gap-3" data-testid="nearby-place">
                    <Photo cover={p.activity.cover} aspect="1/1" className="h-16 w-16 shrink-0 rounded-lg" sizes="64px" credit={false} />
                    <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold">{p.activity.title}</span>
                        {p.onList || isPlanned ? <span className="rounded bg-mark/20 px-1.5 text-[11px] font-medium">On your list</span> : null}
                      </div>
                      <div className="text-xs text-ink-soft">{distanceText(p)}</div>
                      <div className="text-xs" data-testid="nearby-why">
                        {p.why}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                        {go ? (
                          <a href={go.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-sky hover:underline" aria-label={`Walk to ${p.activity.title} with ${go.label}`}>
                            Go
                          </a>
                        ) : null}
                        {alt ? (
                          <a href={alt.url} target="_blank" rel="noopener noreferrer" className="text-sky hover:underline">
                            {alt.label}
                          </a>
                        ) : null}
                        {target && !isPlanned ? (
                          <button type="button" onClick={() => planNow(p)} disabled={planDay.isPending} className="font-medium text-sky hover:underline disabled:opacity-50" data-testid="nearby-plan">
                            Plan now
                          </button>
                        ) : null}
                        {isPlanned ? <span className="text-ok">Planned</span> : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        ) : (
          <p className="text-sm text-ink-soft">Nothing from this trip is within {result.radiusKm} km. Ask Gadaboo for ideas instead.</p>
        )
      ) : null}
      {located && !busy ? (
        <div className="mt-3">
          <Button ref={askButton} size="sm" variant="ghost" onClick={() => setAsking(true)} data-testid="nearby-ask">
            <ChatIcon className="h-3.5 w-3.5" />
            Ask Gadaboo
          </Button>
        </div>
      ) : null}
      {asking ? <AssistantPanel tripId={tripId} onClose={closeAsk} initialDraft={askText(located?.point ?? null)} /> : null}
    </section>
  );
}
