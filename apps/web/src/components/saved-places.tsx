"use client";

import type { SavedPlace } from "@gadaboo/contracts";
import { hasRole } from "@gadaboo/contracts";
import Link from "next/link";
import { useState } from "react";
import { HeartIcon } from "./icons";
import { Photo } from "./photo";
import { Button, ErrorNote, Select, Spinner, Tag } from "./ui";
import { useTrips } from "@/lib/queries";
import { useAddSaved, useSaved, useToggleSave } from "@/lib/saved";

/**
 * Your Saved places (feature 9): one list per person, from every trip you are in, each one ready to add to a
 * trip. On the Me page you pick the trip; on a trip's map it is that trip.
 */

function SavedRow({ place, children }: { place: SavedPlace; children?: React.ReactNode }) {
  const unsave = useToggleSave();
  return (
    <li className="flex items-start gap-3 py-2.5" data-testid="saved-place" data-id={place.id}>
      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg">
        <Photo cover={place.cover} aspect="1/1" sizes="56px" credit={false} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-medium leading-snug">{place.title}</div>
        <div className="text-xs text-ink-soft">{place.cityName}</div>
        {place.tags.length ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {place.tags.slice(0, 3).map((t) => (
              <Tag key={t}>{t}</Tag>
            ))}
          </div>
        ) : null}
        {children}
      </div>
      <button
        type="button"
        className="tap grid h-9 w-9 shrink-0 place-items-center rounded-lg text-err hover:bg-paper-2"
        aria-label={`Remove ${place.title} from Saved`}
        disabled={unsave.isPending}
        onClick={() => unsave.mutate({ activityId: place.id, saved: false })}
      >
        <HeartIcon className="h-4 w-4" fill="currentColor" />
      </button>
    </li>
  );
}

/** Add to a trip picked from a list: the trips you are in, the place's own trips first. */
function AddToTrip({ place }: { place: SavedPlace }) {
  const trips = useTrips();
  const choices = (trips.data ?? []).filter((t) => !t.archivedAt);
  const [tripId, setTripId] = useState("");
  const target = tripId || choices.find((t) => !place.tripIds.includes(t.id) && hasRole(t.role, "editor"))?.id || choices[0]?.id || "";
  const add = useAddSaved(target);
  if (!choices.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <Select aria-label={`Trip to add ${place.title} to`} value={target} onChange={(e) => setTripId(e.target.value)} className="max-w-[14rem] py-1 text-sm">
        {choices.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
            {place.tripIds.includes(t.id) ? " (has it)" : ""}
          </option>
        ))}
      </Select>
      <Button size="sm" disabled={!target || add.isPending} onClick={() => add.mutate(place.id)}>
        Add to trip
      </Button>
    </div>
  );
}

/** The Saved section of the Me page. */
export function SavedPlaces() {
  const saved = useSaved();
  const places = saved.data?.places ?? [];
  return (
    <section className="rounded-2xl border border-line bg-card p-4" aria-labelledby="saved-title" data-testid="saved-places">
      <h2 id="saved-title" className="font-semibold">
        Saved places
      </h2>
      <p className="mt-0.5 text-sm text-ink-soft">Tap the heart on a place on any trip&apos;s map to keep it here. Add it to any trip.</p>
      {saved.isPending ? <Spinner /> : null}
      {saved.error ? <ErrorNote error={saved.error} /> : null}
      {saved.data && !places.length ? <p className="mt-3 text-sm text-ink-faint">Nothing saved yet.</p> : null}
      {places.length ? (
        <ul className="mt-2 divide-y divide-line">
          {places.map((p) => (
            <SavedRow key={p.id} place={p}>
              <AddToTrip place={p} />
            </SavedRow>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * Saved places on a trip's map: the ones this trip has can be shown on the map; the rest can be added to it.
 * Folded until opened, so the list of what is on the map stays first.
 */
export function SavedOnMap({ tripId, onShow, isOnMap }: { tripId: string; onShow(activityId: string): void; isOnMap(activityId: string): boolean }) {
  const saved = useSaved();
  const add = useAddSaved(tripId);
  const [open, setOpen] = useState(false);
  const places = saved.data?.places ?? [];
  if (!saved.data || !places.length) return null;
  return (
    <section className="rounded-2xl border border-line bg-card" aria-labelledby="map-saved-title" data-testid="map-saved">
      <button
        type="button"
        id="map-saved-title"
        className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-ink-soft hover:text-ink"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Your saved places
        <span className="font-mono text-ink-faint">{places.length}</span>
      </button>
      {open ? (
        <ul className="divide-y divide-line border-t border-line px-3">
          {places.map((p) => (
            <SavedRow key={p.id} place={p}>
              <div className="mt-1.5">
                {isOnMap(p.id) ? (
                  <button type="button" className="text-sm font-medium text-sky hover:underline" onClick={() => onShow(p.id)}>
                    Show on the map
                  </button>
                ) : (
                  <Button size="sm" disabled={add.isPending} onClick={() => add.mutate(p.id)}>
                    Add to this trip
                  </Button>
                )}
              </div>
            </SavedRow>
          ))}
        </ul>
      ) : null}
      {!open ? null : (
        <p className="px-3 pb-2 text-xs text-ink-faint">
          All your saved places are on the{" "}
          <Link href="/me" className="text-sky hover:underline">
            Me page
          </Link>
          .
        </p>
      )}
    </section>
  );
}
