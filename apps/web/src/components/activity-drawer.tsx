"use client";

import { useDialogFocus } from "@/lib/focus";
import type { RouteView, StopActivity, StopView } from "@gadaboo/contracts";
import { activityLinks, addDays, dayDate } from "@gadaboo/rules";
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { keys, usePlanToggle, useRouteLibrary } from "@/lib/queries";
import { ActivityItem, NewActivityForm } from "./activity";
import { BookControl } from "./book-sheet";
import { BookingLinks } from "./booking-links";
import { Photo } from "./photo";
import { CityGuides } from "./guides";
import { SuggestedForStop } from "./suggested-for-stop";
import { XIcon } from "./icons";
import { ErrorNote, Spinner } from "./ui";
import { usePulse, useSwipeToClose } from "./motion";

/**
 * A drawer per stop: the city's shared activities (the same list every route
 * through this city sees), with planned toggles, votes and comments.
 */
export function ActivityDrawer({
  routeId,
  tripId,
  stop,
  canEdit,
  canVote,
  onClose,
}: {
  routeId: string;
  tripId: string;
  stop: StopView;
  canEdit: boolean;
  canVote: boolean;
  onClose: () => void;
}) {
  const library = useRouteLibrary(routeId);
  const toggle = usePlanToggle(routeId);
  const panel = useRef<HTMLDivElement>(null);
  const activities = library.data?.find((l) => l.stopId === stop.id)?.activities ?? [];
  const travellers = useQueryClient().getQueryData<RouteView>(keys.route(routeId))?.trip.travellers ?? 1;

  useDialogFocus(panel, onClose);
  useSwipeToClose(panel, onClose);

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Activities in ${stop.city.name}`}>
      <button className="stage-backdrop absolute inset-0 bg-board/40" aria-label="Close activities" onClick={onClose} />
      <div ref={panel} tabIndex={-1} className="stage-drawer relative flex h-full w-full max-w-md flex-col bg-paper shadow-2xl focus:outline-none">
        {stop.city.cover ? (
          <div className="shrink-0" data-testid="drawer-cover">
            <Photo cover={stop.city.cover} aspect="16/9" className="max-h-44" sizes="448px" eager />
          </div>
        ) : null}
        <div className="bg-board px-4 py-4 text-amber-soft">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.25em] text-amber-soft/70">Shared library</div>
              <div className="mt-1 text-xl font-semibold text-amber">
                {stop.city.name} <span className="font-mono text-sm text-amber-soft/70">{stop.city.code}</span>
              </div>
              <div className="font-mono text-xs text-amber-soft/70">
                {dayDate(stop.arrive)} → {dayDate(stop.depart)}
              </div>
            </div>
            <button onClick={onClose} className="-m-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-board-3" aria-label="Close">
              <XIcon />
            </button>
          </div>
          <p className="mt-2 text-xs text-amber-soft/70">
            Every route through {stop.city.name} shares this list. Tick an activity to plan it on this route.
          </p>
        </div>
        <div className="stage-after flex-1 space-y-3 overflow-y-auto p-4">
          <BookingLinks
            label="Tours and tickets on"
            links={activityLinks({ code: stop.city.code, name: stop.city.name, countryIso: stop.city.countryIso })}
          />
          {library.isPending ? <Spinner /> : null}
          {library.error ? <ErrorNote error={library.error} /> : null}
          {library.data && activities.length === 0 ? (
            <p className="text-sm text-ink-soft">No ideas in {stop.city.name} yet.{canEdit ? " Add the first one below." : ""}</p>
          ) : null}
          <ul className="space-y-2">
            {activities.map((a) => (
              <ActivityItem
                key={a.id}
                activity={a}
                canVote={canVote}
                canEdit={canEdit}
                footer={
                  <div className="mt-1.5 empty:hidden">
                    <BookControl
                      target={{ kind: "activity", tripId, activityId: a.id, stopId: stop.id, title: a.title, date: bookingDate(a, stop) }}
                      people={travellers}
                      canBook={canEdit && a.planned}
                    />
                  </div>
                }
                leading={
                  <PlanTick
                    planned={a.planned}
                    disabled={!canEdit}
                    label={`Plan ${a.title} for this stop`}
                    onChange={(planned) => toggle.mutate({ stopId: stop.id, activityId: a.id, planned, title: a.title })}
                  />
                }
              />
            ))}
          </ul>
          <SuggestedForStop
            tripId={tripId}
            routeId={routeId}
            stopId={stop.id}
            cityName={stop.city.name}
            canEdit={canEdit}
            canVote={canVote}
          />
          {canEdit ? <NewActivityForm tripId={tripId} cityCode={stop.city.code} cityName={stop.city.name} /> : null}
          <CityGuides tripId={tripId} cityCode={stop.city.code} cityName={stop.city.name} compact />
        </div>
      </div>
    </div>
  );
}

/** The day to book an activity for: its own date, else the day it is planned on at this stop, else none (open date). */
function bookingDate(a: StopActivity, stop: StopView): string | null {
  if (a.when && "on" in a.when) return a.when.on;
  return a.planned && a.day ? addDays(stop.arrive, a.day - 1) : null;
}

/**
 * The "planned" tick. The box is the size it always was, but the square around it takes the tap too (36px, where
 * the box alone was 16), and planning something gives it a beat so the change is seen.
 */
function PlanTick({ planned, disabled, label, onChange }: { planned: boolean; disabled: boolean; label: string; onChange: (planned: boolean) => void }) {
  const confirm = usePulse();
  return (
    <label className={`-mx-2.5 -mb-2.5 -mt-1.5 grid h-9 w-9 shrink-0 place-items-center rounded-lg ${disabled ? "" : "cursor-pointer hover:bg-paper-2"}`}>
      <input
        type="checkbox"
        checked={planned}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.checked);
          if (e.target.checked) confirm.pulse();
        }}
        aria-label={label}
        className={`h-4 w-4 rounded accent-ok ${confirm.className}`}
      />
    </label>
  );
}
