import {
  activityPageQuery,
  cityCode,
  commentBody,
  createActivityBody,
  patchActivityBody,
  placeBody,
  voteBody,
  type ActivityFacets,
  type ActivityPage,
  type ActivityPageQuery,
  type CommentBody,
  type CreateActivityBody,
  type FoundPlace,
  type LibraryActivity,
  type PatchActivityBody,
  type PlaceBody,
  type PlaceLookupResult,
  type VoteBody,
} from "@trippr/contracts";
import { AppError, notFound } from "../../errors";
import { parse } from "../../parse";
import { refuseDemo, type Actor, type OpsDeps } from "./shared";

/** What a place lookup found, as the pin it becomes. */
const pinOf = (place: FoundPlace, mapsUrl: string | null) => ({
  point: place.lat != null && place.lon != null ? { lat: place.lat, lon: place.lon } : null,
  address: place.address ?? null,
  status: place.placeStatus ?? null,
  mapsUrl,
});

/** A short note for the person when the pin needs a look. */
export const pinNote = (place: FoundPlace | null | undefined): string =>
  place?.placeStatus === "check" ? " Check the pin on the map." : place?.placeStatus === "not_found" ? " Couldn't find it on the map." : "";

/** Whether a lookup found anything a pin can be made from. */
const hasPin = (place: FoundPlace | null | undefined): place is FoundPlace => Boolean(place && (place.placeStatus || place.mapsUrl));

/** The trip's shared ideas: activities belong to a city, so every route through that city sees them. */
export function activityOps({ repos, guards, places, notify }: OpsDeps) {
  async function create(actor: Actor, input: CreateActivityBody): Promise<LibraryActivity> {
    refuseDemo(actor);
    const body = parse(createActivityBody, input);
    await guards.trip(actor, body.tripId, "editor");
    if (!(await repos.cities.get(body.cityCode))) throw notFound(`City ${body.cityCode}`);
    const id = await repos.activities.create(actor.id, body);
    notify(body.tripId, { kind: "activities" }, actor.id);
    return (await repos.activities.get(body.tripId, actor.id, id))!;
  }

  async function comment(actor: Actor, activityId: string, input: CommentBody) {
    refuseDemo(actor);
    const { tripId } = await guards.activity(actor, activityId, "viewer");
    const { text } = parse(commentBody, input);
    await repos.activities.addComment(actor.id, activityId, text);
    notify(tripId, { kind: "activities" }, actor.id);
    return repos.activities.comments(activityId);
  }

  return {
    /** Every activity in the trip, for the library screen. */
    async list(actor: Actor, tripId: string): Promise<LibraryActivity[]> {
      await guards.trip(actor, tripId, "viewer");
      return repos.activities.list(tripId, actor.id);
    },

    /** The whole library, catalogue included, filtered and paged. */
    async page(actor: Actor, tripId: string, query: ActivityPageQuery = {}): Promise<ActivityPage> {
      await guards.trip(actor, tripId, "viewer");
      return repos.activities.page(tripId, actor.id, parse(activityPageQuery, query));
    },

    /** What the filter menus offer and the library's headline numbers. */
    async facets(actor: Actor, tripId: string): Promise<ActivityFacets> {
      await guards.trip(actor, tripId, "viewer");
      return repos.activities.facets(tripId);
    },

    /** The shared library for one city. */
    async inCity(actor: Actor, tripId: string, code: string): Promise<LibraryActivity[]> {
      await guards.trip(actor, tripId, "viewer");
      return repos.activities.list(tripId, actor.id, { cityCode: parse(cityCode, code) });
    },

    /** Create an activity once; it shows up in every route that stops in its city. */
    create,

    /**
     * Creates an idea that came with a place lookup (from the inbox or the assistant): the links and date the lookup
     * found go on the idea, an optional first comment says where it came from, and the pin follows the geocoder
     * ("placed" only when the lookup was confident). `pinNote` tells the person when the pin needs a look.
     */
    async createFound(
      actor: Actor,
      input: CreateActivityBody,
      found: { place?: FoundPlace | null; comment?: string | null },
    ): Promise<{ activity: LibraryActivity; pinNote: string }> {
      const place = found.place ?? null;
      const activity = await create(actor, {
        ...input,
        // What the place lookup found; absent when it didn't run.
        ...(place?.website ? { website: place.website } : {}),
        ...(place?.ticketUrl ? { ticketUrl: place.ticketUrl } : {}),
        ...(place?.reserveUrl ? { reserveUrl: place.reserveUrl } : {}),
        ...(place?.eventDate ? { when: { on: place.eventDate } } : {}),
      });
      if (found.comment) await comment(actor, activity.id, { text: found.comment.slice(0, 280) });
      if (!hasPin(place)) return { activity, pinNote: "" };
      await places.pinFound({ id: activity.id, placeStatus: activity.placeStatus }, pinOf(place, place.mapsUrl ?? null));
      notify(input.tripId, { kind: "activities" }, actor.id);
      return { activity, pinNote: pinNote(place) };
    },

    /** Edit an activity everywhere it appears. Absent fields are left as they are; null clears them. */
    async patch(actor: Actor, activityId: string, input: PatchActivityBody): Promise<LibraryActivity | null> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activityId, "editor");
      const body = parse(patchActivityBody, input);
      const given = (input ?? {}) as Record<string, unknown>;
      await repos.activities.patch(activityId, {
        title: body.title,
        tags: body.tags,
        ...("when" in given ? { when: body.when ?? null } : {}),
        ...("url" in given ? { url: body.url ?? null } : {}),
        ...("costCad" in given ? { costCad: body.costCad ?? null } : {}),
        ...("website" in given ? { website: body.website ?? null } : {}),
        ...("ticketUrl" in given ? { ticketUrl: body.ticketUrl ?? null } : {}),
        ...("reserveUrl" in given ? { reserveUrl: body.reserveUrl ?? null } : {}),
      });
      notify(tripId, { kind: "activities" }, actor.id);
      return repos.activities.get(tripId, actor.id, activityId);
    },

    /**
     * Gives an existing idea the pin a place lookup found, unless someone placed it by hand, or it already has one
     * and the new find isn't confident. Its own Google Maps link is kept. Returns whether the pin changed.
     */
    async pinFound(actor: Actor, activity: LibraryActivity, place: FoundPlace): Promise<boolean> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activity.id, "editor");
      const pinned = activity.lat != null && activity.lon != null;
      const better = !pinned || place.placeStatus === "placed";
      if (!hasPin(place) || activity.placeStatus === "manual" || !better) return false;
      await places.pinFound(activity, pinOf(place, activity.mapsUrl ? null : (place.mapsUrl ?? null)));
      notify(tripId, { kind: "activities" }, actor.id);
      return true;
    },

    /** Find the activity's pin from its name and city (OpenStreetMap). */
    async lookup(actor: Actor, activityId: string): Promise<PlaceLookupResult> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activityId, "editor");
      if (!places.enabled) throw new AppError(503, "unavailable", "Finding places is turned off on this server");
      const activity = await repos.activities.get(tripId, actor.id, activityId);
      if (!activity) throw notFound("Activity");
      const outcome = await places.lookup(activity);
      if (outcome !== "skipped") notify(tripId, { kind: "activities" }, actor.id);
      return { activity: (await repos.activities.get(tripId, actor.id, activityId))!, outcome };
    },

    /** Put the pin somewhere by hand: { lat, lon }, { link } (Google or Apple Maps) or { clear: true }. */
    async place(actor: Actor, activityId: string, input: PlaceBody): Promise<LibraryActivity | null> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activityId, "editor");
      const body = parse(placeBody, input);
      const activity = await repos.activities.get(tripId, actor.id, activityId);
      if (!activity) throw notFound("Activity");
      await places.place(activity, body);
      notify(tripId, { kind: "activities" }, actor.id);
      return repos.activities.get(tripId, actor.id, activityId);
    },

    /** Delete an activity everywhere: unplans it from every route and drops its votes and comments. */
    async remove(actor: Actor, activityId: string): Promise<void> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activityId, "editor");
      await repos.activities.delete(activityId);
      notify(tripId, { kind: "activities" }, actor.id);
    },

    /** { value: 1 or -1 }; 0 clears your vote. Viewers can vote. */
    async vote(actor: Actor, activityId: string, input: VoteBody): Promise<LibraryActivity | null> {
      refuseDemo(actor);
      const { tripId } = await guards.activity(actor, activityId, "viewer");
      const { value } = parse(voteBody, input);
      await repos.activities.vote(actor.id, activityId, value);
      notify(tripId, { kind: "activities" }, actor.id);
      return repos.activities.get(tripId, actor.id, activityId);
    },

    async comments(actor: Actor, activityId: string) {
      await guards.activity(actor, activityId, "viewer");
      return repos.activities.comments(activityId);
    },

    /** Viewers can comment. */
    comment,
  };
}

export type ActivityOps = ReturnType<typeof activityOps>;
