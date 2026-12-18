"use client";

import type { GraphNode, LibraryActivity, StopView } from "@gadaboo/contracts";
import { dayDate, type Itinerary } from "@gadaboo/rules";
import Link from "next/link";
import { useState } from "react";
import { ActivityItem } from "@/components/activity";
import { MentionedIn } from "@/components/guides";
import { ChatIcon, HeartIcon, ThumbDownIcon, ThumbUpIcon } from "@/components/icons";
import { usePulse } from "@/components/motion";
import { Photo } from "@/components/photo";
import { PlaceEditor } from "@/components/place-editor";
import { PlaceLinks } from "@/components/place-links";
import { SwipeMedia } from "@/components/swipe-media";
import { Button, Select, Tag } from "@/components/ui";
import { TAG_LABEL, type ActivityTag } from "@/lib/graph-palette";
import { activityFromNode, itemKind, planDays, planStopFor, type MapItem } from "@/lib/map-features";
import { useMedia } from "@/lib/media";
import { coverFromMedia } from "@/lib/photo";
import { useLookupPlace, useVote } from "@/lib/queries";
import { routeHref } from "@/lib/routes";
import { usePlanToggle } from "@/lib/route-save";
import { refreshTripPlaces, useToggleSave } from "@/lib/saved";
import { plannedDay, whenText } from "@/lib/when";
import { useQueryClient } from "@tanstack/react-query";
import { ShapeGlyph } from "./glyph";

/** Yes votes minus no votes, as a score: "votes +2", "votes −1". */
export const scoreText = (net: number) => `votes ${net > 0 ? "+" : "−"}${Math.abs(net)}`;

/** The place's own cover, else the first photo or clip the media lookup finds. */
function PinMedia({ tripId, activity }: { tripId: string; activity: Pick<LibraryActivity, "id" | "cover" | "title"> }) {
  const media = useMedia(tripId, activity.cover ? undefined : activity.id);
  const [broken, setBroken] = useState(false);
  if (activity.cover) return <Photo cover={activity.cover} aspect="16/9" sizes="(min-width: 1024px) 352px, 100vw" eager />;
  if (media.isPending && !media.isError) return <div className="aspect-video w-full animate-pulse bg-paper-2" aria-hidden />;
  const first = media.data?.[0];
  if (!first || broken) return null;
  if (first.kind === "image") return <Photo cover={coverFromMedia(media.data)} aspect="16/9" sizes="(min-width: 1024px) 352px, 100vw" eager />;
  return (
    <div className="relative aspect-video w-full overflow-hidden bg-board" data-testid="pin-clip">
      <SwipeMedia items={[first]} index={0} active onBroken={() => setBroken(true)} />
    </div>
  );
}

export interface PinCardProps {
  tripId: string;
  routeId: string;
  item: MapItem;
  node: GraphNode | undefined;
  /** The place as the library has it (votes, your vote, cover, summary), when it is an activity. */
  activity: LibraryActivity | null;
  stop: StopView | undefined;
  stops: StopView[];
  itinerary: Itinerary | null;
  canEdit: boolean;
  canVote: boolean;
  /** Whether this member can keep a Saved list (not the demo account). */
  canSave: boolean;
  saved: boolean;
  /** Showing the whole activity (comments, edit menu) under the card. */
  expanded: boolean;
  onExpand(next: boolean): void;
  onClose(): void;
}

/**
 * The map's pin card (feature 9): the photo or clip on top, the title, tags and one-line summary, votes that work
 * right here, the comment count, ways to add it to the trip, and the link chips. A heart saves it to your own list.
 */
export function PinCard({ tripId, routeId, item, node, activity, stop, stops, itinerary, canEdit, canVote, canSave, saved, expanded, onExpand, onClose }: PinCardProps) {
  const qc = useQueryClient();
  const [moving, setMoving] = useState(false);
  const [pickingDay, setPickingDay] = useState(false);
  const vote = useVote();
  const plan = usePlanToggle(routeId);
  const save = useToggleSave();
  const lookup = useLookupPlace();
  const upPulse = usePulse();
  const downPulse = usePulse();

  // An activity's own fields from the library when it has loaded, else rebuilt from the map's node.
  const fromNode = node?.type === "activity" ? activityFromNode(node, item.cityName) : null;
  const place = activity ?? fromNode;
  const isExplore = item.layer === "explore";
  const facts: string[] = [];
  if (place) {
    const w = whenText(place.when);
    if (w) facts.push(w);
    const d = plannedDay(itinerary, place.id);
    if (d) facts.push(`Planned for ${d}`);
    if (place.address) facts.push(place.address);
  }
  if (node?.type === "hotel") {
    const price = node.attrs.priceCadPerNight;
    if (typeof price === "number") facts.push(`$${price} CAD a night${node.attrs.priceBasis === "person" ? " per person" : ""}`);
    if (typeof node.attrs.rating === "number") facts.push(`Rated ${node.attrs.rating}/10`);
  }
  if (node?.type === "station" && node.attrs.stationKind) facts.push(String(node.attrs.stationKind).toUpperCase());
  if (node?.type === "area") {
    const vibes = Array.isArray(node.attrs.vibes) ? (node.attrs.vibes as string[]) : [];
    if (vibes.length) facts.push(vibes.join(", "));
    if (node.attrs.note) facts.push(String(node.attrs.note));
  }
  if (stop) facts.push(`${stop.nights} night${stop.nights === 1 ? "" : "s"}, ${dayDate(stop.arrive)} to ${dayDate(stop.depart)}`);
  const hotelUrl = node?.type === "hotel" && typeof node.attrs.url === "string" ? node.attrs.url : null;

  const tags = place?.tags.length ? place.tags : item.tags;
  const summary = activity?.enrichment?.summary ?? null;
  const votes = activity?.votes ?? item.votes;
  const myVote = activity?.myVote ?? 0;
  const comments = activity?.commentCount ?? fromNode?.commentCount ?? 0;

  // Adding: plan an idea at the route's stop in its city (or on one of that stop's days), or make a place an idea.
  const planned = Boolean(place && activity?.plannedIn.some((p) => p.routeId === routeId)) || item.layer === "planned";
  const planStop = place && !planned ? planStopFor(place.cityCode || item.cityCode, stops) : null;
  const days = planStop ? planDays(itinerary, new Set(stops.filter((s) => s.city.code === planStop.city.code).map((s) => s.id))) : [];
  const done = () => refreshTripPlaces(qc, tripId);
  const cast = (value: -1 | 1) => {
    if (!place) return;
    vote.mutate({ activityId: place.id, value: myVote === value ? 0 : value }, { onSettled: done });
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-card" data-testid="map-card" aria-label={`Details: ${item.label}`}>
      {place ? <PinMedia key={place.id} tripId={tripId} activity={{ id: place.id, cover: place.cover, title: place.title }} /> : null}
      {!place && stop?.city.cover ? <Photo cover={stop.city.cover} aspect="16/9" sizes="(min-width: 1024px) 352px, 100vw" /> : null}
      <div className="p-3">
        <div className="flex items-start gap-2">
          <ShapeGlyph shape={item.shape} color={item.color} n={item.n} className="mt-0.5 h-5 w-5" />
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold leading-snug">{item.label}</h2>
            <div className="text-xs text-ink-soft">
              {itemKind(item)}
              {item.cityName && item.layer !== "route" ? ` · ${item.cityName}` : ""}
            </div>
          </div>
          {place && canSave ? (
            <button
              type="button"
              className={`tap grid h-9 w-9 shrink-0 place-items-center rounded-lg ${saved ? "text-err" : "text-ink-faint hover:bg-paper-2 hover:text-ink"}`}
              aria-pressed={saved}
              aria-label={saved ? `Remove ${place.title} from Saved` : `Save ${place.title}`}
              title={saved ? "Saved. Tap to remove" : "Save to your list"}
              data-testid="pin-save"
              disabled={save.isPending}
              onClick={() => save.mutate({ activityId: place.id, saved: !saved, title: place.title })}
            >
              <HeartIcon className="h-4.5 w-4.5" fill={saved ? "currentColor" : "none"} />
            </button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close details">
            Close
          </Button>
        </div>

        {item.approximate ? (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-ink-soft" data-testid="pin-approximate">
            <Tag tone="amber">Approximate</Tag>
            <span>{item.type === "stop" ? "This city has no exact location yet." : "Shown near the city centre until it has a pin."}</span>
            {place && canEdit && item.type === "activity" ? (
              <button type="button" className="font-medium text-sky hover:underline" disabled={lookup.isPending} onClick={() => lookup.mutate(place.id, { onSettled: done })}>
                {lookup.isPending ? "Looking…" : "Find the exact spot"}
              </button>
            ) : null}
          </p>
        ) : null}

        {tags.length ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {tags.map((t) => (
              <Tag key={t}>{TAG_LABEL[t as ActivityTag] ?? t}</Tag>
            ))}
          </div>
        ) : null}
        {summary ? (
          <p className="mt-2 text-sm" data-testid="pin-summary">
            {summary}
            {activity?.enrichment?.aiLabel ? <span className="block text-[11px] text-ink-faint">{activity.enrichment.aiLabel}</span> : null}
          </p>
        ) : null}

        {place ? (
          <div className="mt-2 flex items-center gap-1" data-testid="pin-votes">
            <button
              type="button"
              aria-label={`Vote up ${place.title}`}
              aria-pressed={myVote === 1}
              disabled={!canVote || vote.isPending}
              onClick={() => {
                cast(1);
                if (myVote !== 1) upPulse.pulse();
              }}
              className={`grid h-9 w-9 place-items-center rounded-lg ${myVote === 1 ? "bg-ok/15 text-ok" : "text-ink-faint hover:bg-paper-2 hover:text-ink"} disabled:opacity-40 ${upPulse.className}`}
            >
              <ThumbUpIcon fill={myVote === 1 ? "currentColor" : "none"} fillOpacity={0.25} />
            </button>
            <span className="min-w-6 text-center font-mono text-xs font-semibold tabular-nums" data-testid="pin-vote-count" title="Yes votes minus no votes">
              {votes}
            </span>
            <button
              type="button"
              aria-label={`Vote down ${place.title}`}
              aria-pressed={myVote === -1}
              disabled={!canVote || vote.isPending}
              onClick={() => {
                cast(-1);
                if (myVote !== -1) downPulse.pulse();
              }}
              className={`grid h-9 w-9 place-items-center rounded-lg ${myVote === -1 ? "bg-err/15 text-err" : "text-ink-faint hover:bg-paper-2 hover:text-ink"} disabled:opacity-40 ${downPulse.className}`}
            >
              <ThumbDownIcon fill={myVote === -1 ? "currentColor" : "none"} fillOpacity={0.25} />
            </button>
            <button
              type="button"
              className="ml-2 inline-flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-xs text-ink-soft hover:bg-paper-2 hover:text-ink"
              aria-expanded={expanded}
              onClick={() => onExpand(!expanded)}
              data-testid="pin-comments"
            >
              <ChatIcon className="h-3.5 w-3.5" />
              {comments} comment{comments === 1 ? "" : "s"}
            </button>
          </div>
        ) : item.votes ? (
          <p className="mt-2 text-xs text-ink-soft">{scoreText(item.votes)}</p>
        ) : null}

        {facts.length ? (
          <ul className="mt-2 space-y-0.5 text-sm text-ink-soft">
            {facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : null}

        {place && (isExplore || planStop) ? (
          <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="pin-add">
            {isExplore ? (
              <Button size="sm" variant="primary" disabled={!canVote || vote.isPending} onClick={() => cast(1)} data-testid="pin-add-to-trip" title="Adds it to the group's ideas with your vote">
                Add to trip
              </Button>
            ) : null}
            {planStop && canEdit ? (
              <>
                <Button
                  size="sm"
                  variant={isExplore ? "secondary" : "primary"}
                  disabled={plan.isPending}
                  onClick={() => plan.mutate({ stopId: planStop.id, activityId: place.id, planned: true, title: place.title })}
                  data-testid="pin-plan"
                >
                  Plan at {planStop.city.name}
                </Button>
                {days.length ? (
                  pickingDay ? (
                    <Select
                      aria-label={`Day to plan ${place.title}`}
                      className="max-w-full"
                      autoFocus
                      defaultValue=""
                      onChange={(e) => {
                        const pick = days[Number(e.target.value)];
                        if (!pick) return;
                        plan.mutate({ stopId: pick.stopId, activityId: place.id, planned: true, title: place.title, day: pick.day });
                        setPickingDay(false);
                      }}
                      onBlur={() => setPickingDay(false)}
                    >
                      <option value="" disabled>
                        Pick a day
                      </option>
                      {days.map((d, i) => (
                        <option key={`${d.stopId}:${d.day}`} value={i}>
                          {d.label} · {dayDate(d.date)}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Button size="sm" onClick={() => setPickingDay(true)} data-testid="pin-plan-day">
                      Plan for a day…
                    </Button>
                  )
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {place ? <MentionedIn tripId={tripId} activityId={place.id} /> : null}
        {place ? <PlaceLinks activity={place} className="mt-2 text-sm" /> : null}
        {hotelUrl ? (
          <a href={hotelUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-sky hover:underline">
            Hotel website
          </a>
        ) : null}
        {stop ? (
          <Link href={routeHref(tripId, routeId)} className="mt-2 inline-block text-sm text-sky hover:underline">
            Open in the route editor
          </Link>
        ) : null}
        {place && canEdit && !isExplore && !expanded ? (
          moving ? (
            <PlaceEditor activity={place} onClose={() => setMoving(false)} />
          ) : (
            <div className="mt-2">
              <Button size="sm" onClick={() => setMoving(true)} data-testid="move-pin">
                Move pin
              </Button>
            </div>
          )
        ) : null}

        {expanded && activity ? (
          <ul className="mt-3" data-testid="pin-full">
            <ActivityItem activity={activity} canVote={canVote} canEdit={canEdit && !isExplore} />
          </ul>
        ) : null}
      </div>
    </section>
  );
}
