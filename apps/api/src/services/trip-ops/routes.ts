import {
  addStopBody,
  createLegBody,
  patchLegBody,
  patchRouteBody,
  patchStopBody,
  planBody,
  reorderBody,
  setNightsBody,
  stayBody,
  versionQuery,
  type AddStopBody,
  type CreateLegBody,
  type Hub,
  type HubRef,
  type LegPrivate,
  type PatchLegBody,
  type PatchRouteBody,
  type PatchStopBody,
  type PlanBody,
  type ReorderBody,
  type Role,
  type RouteView,
  type SetNightsBody,
  type StayBody,
  type StopLibrary,
} from "@trippr/contracts";
import type { z } from "zod";
import { badRequest, notFound, versionConflict } from "../../errors";
import { newId } from "../../ids";
import { parse } from "../../parse";
import type { StoredRoute } from "../../repositories";
import { buildRouteView } from "../route-view";
import { arriveModeAfterDelete, arriveModeAfterPatch, checkAlsoNights, checkNights, nextHomeSeq, placeLeg, placeStop, reorderStops, stayWrite } from "./route-plans";
import { refuseDemo, type Actor, type OpsDeps } from "./shared";

/** The route version a delete was made against; a number, or the text of one from a query string. */
export type AtVersion = { version?: unknown };

/**
 * A route's structure: its stops, what is planned at them, the tickets between them and the hotels. Every write
 * here is guarded by the route's version (a stale one is a 409), tells open clients, and answers with the whole
 * route as the actor may see it.
 */
export function routeOps({ repos, guards, ideas, notify }: OpsDeps) {
  async function load(routeId: string): Promise<StoredRoute> {
    const stored = await repos.routes.load(routeId);
    if (!stored) throw notFound("Route");
    return stored;
  }

  /** The route with the version the caller sent, or a 409 naming the current one. */
  async function loadAt(routeId: string, version: number): Promise<StoredRoute> {
    const stored = await load(routeId);
    if (stored.route.version !== version) throw versionConflict(stored.route.version);
    return stored;
  }

  async function view(routeId: string, role: Role): Promise<RouteView> {
    const built = buildRouteView(await load(routeId), role);
    // Cities the catalogue doesn't cover get ideas looked up in the background (once per trip and city).
    void ideas.ensure(built.route.tripId, built.stops.map((s) => s.city.code));
    return built;
  }

  /** A null version from a guarded write means someone else saved first. */
  async function saved(routeId: string, newVersion: number | null, role: Role, who: { tripId: string; by: string }): Promise<RouteView> {
    if (newVersion === null) throw versionConflict((await load(routeId)).route.version);
    notify(who.tripId, { kind: "route", routeId }, who.by);
    return view(routeId, role);
  }

  async function requireHubs(refs: HubRef[]): Promise<Map<string, Hub>> {
    const hubs = await repos.explorer.getHubs(refs.map((r) => r.id));
    for (const r of refs) {
      const hub = hubs.get(r.id);
      if (!hub || hub.kind !== r.kind) throw badRequest(`Unknown ${r.kind} "${r.id}"`);
    }
    return hubs;
  }

  /** A leg as the repository stores it: every optional field present, null when it wasn't given. */
  const legFields = (body: z.output<typeof createLegBody>, id: string, seq: number) => ({
    id,
    seq,
    mode: body.mode,
    status: body.status,
    from: body.from.id,
    to: body.to.id,
    operator: body.operator ?? null,
    number: body.number ?? null,
    departAt: body.departAt ?? null,
    arriveAt: body.arriveAt ?? null,
    durationMin: body.durationMin ?? null,
    priceCad: body.priceCad ?? null,
    bookingRef: body.bookingRef ?? null,
    seat: body.seat ?? null,
    freeCancelUntil: body.freeCancelUntil ?? null,
  });

  return {
    /** Stops, cities, planned activities, computed dates and checks. */
    async get(actor: Actor, routeId: string): Promise<RouteView> {
      const { role } = await guards.route(actor, routeId, "viewer");
      return view(routeId, role);
    },

    /** Rename, tags, isCurrent. */
    async patch(actor: Actor, routeId: string, input: PatchRouteBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, tripId } = await guards.route(actor, routeId, "editor");
      const body = parse(patchRouteBody, input);
      const version = await repos.routes.patch(routeId, body.version, { name: body.name, tags: body.tags, makeCurrent: body.isCurrent === true });
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    async remove(actor: Actor, routeId: string): Promise<void> {
      refuseDemo(actor);
      const { tripId } = await guards.route(actor, routeId, "owner");
      await repos.routes.delete(routeId);
      notify(tripId, { kind: "trip" }, actor.id);
    },

    /** Each stop's shared city library, with planned flags and votes. */
    async library(actor: Actor, routeId: string): Promise<StopLibrary[]> {
      await guards.route(actor, routeId, "viewer");
      const [stored, byStop] = await Promise.all([load(routeId), repos.routes.library(routeId, actor.id)]);
      return stored.stops.map((s) => ({ stopId: s.id, cityCode: s.city.code, activities: byStop.get(s.id)?.activities ?? [] }));
    },

    // --- stops --------------------------------------------------------------------

    /** Add a stop { cityCode, nights, position }, with an optional trade of nights that keeps a booked date in place. */
    async addStop(actor: Actor, routeId: string, input: AddStopBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, tripId } = await guards.route(actor, routeId, "editor");
      const body = parse(addStopBody, input);
      const [stored, city] = await Promise.all([load(routeId), repos.cities.get(body.cityCode)]);
      if (!city) throw notFound(`City ${body.cityCode}`);
      if (stored.route.version !== body.version) throw versionConflict(stored.route.version);
      const also = body.alsoNights ?? [];
      checkAlsoNights(stored.stops, also);
      const stopId = newId("st");
      const { order, orders } = placeStop(stored.stops, stopId, body.position);
      let version = await repos.routes.addStop(routeId, body.version, { id: stopId, cityCode: body.cityCode, nights: body.nights, arriveMode: body.arriveMode, order }, orders);
      // The trade that keeps a booked date in place, right after the stop goes in.
      if (version !== null && also.length) version = await repos.routes.setNights(routeId, version, also);
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    /** Reorder: { stopIds: [...], version }. */
    async reorder(actor: Actor, routeId: string, input: ReorderBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, tripId } = await guards.route(actor, routeId, "editor");
      const body = parse(reorderBody, input);
      const stored = await loadAt(routeId, body.version);
      const version = await repos.routes.reorder(routeId, body.version, reorderStops(stored.stops, body.stopIds));
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    /** Nights for several stops at once: { nights: [{ stopId, nights }], version }. */
    async setNights(actor: Actor, routeId: string, input: SetNightsBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, tripId } = await guards.route(actor, routeId, "editor");
      const body = parse(setNightsBody, input);
      const stored = await loadAt(routeId, body.version);
      checkNights(stored.stops, body.nights);
      return saved(routeId, await repos.routes.setNights(routeId, body.version, body.nights), role, { tripId, by: actor.id });
    },

    /** Nights, travel mode, travel note, notes. */
    async patchStop(actor: Actor, stopId: string, input: PatchStopBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const body = parse(patchStopBody, input);
      return saved(routeId, await repos.routes.patchStop(stopId, body.version, body), role, { tripId, by: actor.id });
    },

    async removeStop(actor: Actor, stopId: string, at: AtVersion): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const { version } = parse(versionQuery, at);
      return saved(routeId, await repos.routes.deleteStop(stopId, version), role, { tripId, by: actor.id });
    },

    // --- plans ----------------------------------------------------------------------

    /** Plan an activity at a stop. Idempotent, so it needs no version. Absent fields keep their stored value; null clears them. */
    async plan(actor: Actor, stopId: string, activityId: string, input: PlanBody = {}): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const activity = await guards.activity(actor, activityId, "viewer");
      if (activity.tripId !== tripId) throw notFound("Activity");
      const body = parse(planBody, input);
      const given = (input ?? {}) as Record<string, unknown>;
      const when = {
        ...("day" in given ? { day: body.day ?? null } : {}),
        ...("startTime" in given ? { startTime: body.startTime ?? null } : {}),
        ...("durationMin" in given ? { durationMin: body.durationMin ?? null } : {}),
      };
      if (!(await repos.routes.plan(stopId, activityId, when))) throw badRequest("That activity is in a different city from this stop");
      notify(tripId, { kind: "route", routeId }, actor.id);
      return view(routeId, role);
    },

    async unplan(actor: Actor, stopId: string, activityId: string): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      await repos.routes.unplan(stopId, activityId);
      notify(tripId, { kind: "route", routeId }, actor.id);
      return view(routeId, role);
    },

    // --- legs -----------------------------------------------------------------------

    /** A ticket into a stop. Its position among the stop's legs decides whether the stop's arrive mode follows it. */
    async addLeg(actor: Actor, stopId: string, input: CreateLegBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const body = parse(createLegBody, input);
      const stored = await loadAt(routeId, body.version);
      const stop = stored.stops.find((s) => s.id === stopId)!;
      await requireHubs([body.from, body.to]);
      const { seq, arriveMode, shift } = placeLeg(stop, body);
      const version = await repos.routes.addLeg(stopId, body.version, legFields(body, newId("lg"), seq), arriveMode);
      // Inserting in the middle: shift the legs after it.
      if (version !== null) await repos.routes.reseqLegs(stopId, shift);
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    /** A ticket home after the last stop. A booked one fixes the home date. */
    async addHomeLeg(actor: Actor, routeId: string, input: CreateLegBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, tripId } = await guards.route(actor, routeId, "editor");
      const body = parse(createLegBody, input);
      const stored = await loadAt(routeId, body.version);
      await requireHubs([body.from, body.to]);
      const version = await repos.routes.addHomeLeg(routeId, body.version, legFields(body, newId("lg"), nextHomeSeq(stored.homeLegs)));
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    async patchLeg(actor: Actor, legId: string, input: PatchLegBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId, stopId } = await guards.leg(actor, legId, "editor");
      const body = parse(patchLegBody, input);
      const refs = [body.from, body.to].filter((r): r is HubRef => r != null);
      if (refs.length) await requireHubs(refs);
      const stored = await load(routeId);
      // A ticket home hangs off the route rather than a stop.
      const home = stopId === null;
      const legs = home ? stored.homeLegs : (stored.stops.find((s) => s.id === stopId)?.legs ?? []);
      const flag = (key: keyof typeof body) => ({ [`set${key[0]!.toUpperCase()}${key.slice(1)}`]: body[key] !== undefined, [key]: body[key] ?? null });
      const version = await repos.routes.patchLeg(
        legId,
        body.version,
        {
          mode: body.mode ?? null,
          status: body.status ?? null,
          seq: body.seq ?? null,
          arriveMode: arriveModeAfterPatch(legs, legId, body),
          ...flag("operator"),
          ...flag("number"),
          ...flag("departAt"),
          ...flag("arriveAt"),
          ...flag("durationMin"),
          ...flag("priceCad"),
          ...flag("bookingRef"),
          ...flag("seat"),
          ...flag("freeCancelUntil"),
        },
        home,
      );
      if (version !== null) {
        if (body.from) await repos.routes.setLegHub(legId, "from", body.from.id);
        if (body.to) await repos.routes.setLegHub(legId, "to", body.to.id);
      }
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    async removeLeg(actor: Actor, legId: string, at: AtVersion): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId, stopId } = await guards.leg(actor, legId, "editor");
      const { version } = parse(versionQuery, at);
      const stored = await load(routeId);
      const legs = stored.stops.find((s) => s.id === stopId)?.legs ?? [];
      return saved(routeId, await repos.routes.deleteLeg(legId, version, arriveModeAfterDelete(legs, legId), stopId === null), role, { tripId, by: actor.id });
    },

    /** Booking reference and seat: editors and the owner only. */
    async legPrivate(actor: Actor, legId: string): Promise<LegPrivate> {
      await guards.leg(actor, legId, "editor");
      const row = await repos.routes.legPrivate(legId);
      if (!row) throw notFound("Leg");
      return row;
    },

    // --- stays ----------------------------------------------------------------------

    /** Shortlist, choose or book a hotel for a stop. One chosen or booked hotel per stop. */
    async setStay(actor: Actor, stopId: string, hotelId: string, input: StayBody): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const hotelAccess = await guards.hotel(actor, hotelId, "viewer");
      if (hotelAccess.tripId !== tripId) throw notFound("Hotel");
      const body = parse(stayBody, input);
      const stored = await loadAt(routeId, body.version);
      const hotel = await repos.explorer.getHotel(tripId, actor.id, hotelId);
      const stop = stored.stops.find((s) => s.id === stopId)!;
      if (!hotel) throw notFound("Hotel");
      if (hotel.cityCode !== stop.city.code) throw badRequest(`${hotel.name} is in ${hotel.cityName}, not ${stop.city.name}`);
      const dates = buildRouteView(stored, role).stops.find((s) => s.id === stopId)!;
      const booked = stop.stays.find((s) => s.hotel.id === hotelId && s.status === "booked");
      const version = await repos.routes.setStay(stopId, hotelId, body.version, stayWrite(dates, booked, body));
      if (version !== null && body.status !== "shortlist") await repos.routes.demoteOtherStays(stopId, hotelId);
      return saved(routeId, version, role, { tripId, by: actor.id });
    },

    async removeStay(actor: Actor, stopId: string, hotelId: string, at: AtVersion): Promise<RouteView> {
      refuseDemo(actor);
      const { role, routeId, tripId } = await guards.stop(actor, stopId, "editor");
      const { version } = parse(versionQuery, at);
      const stored = await load(routeId);
      if (!stored.stops.find((s) => s.id === stopId)?.stays.some((s) => s.hotel.id === hotelId)) throw notFound("Stay");
      return saved(routeId, await repos.routes.deleteStay(stopId, hotelId, version), role, { tripId, by: actor.id });
    },
  };
}

export type RouteOps = ReturnType<typeof routeOps>;
