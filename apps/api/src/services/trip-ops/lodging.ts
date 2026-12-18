import {
  cityCode,
  createAreaBody,
  createHotelBody,
  patchAreaBody,
  patchHotelBody,
  voteBody,
  type Area,
  type CreateAreaBody,
  type CreateHotelBody,
  type Hotel,
  type PatchAreaBody,
  type PatchHotelBody,
  type VoteBody,
} from "@trippr/contracts";
import { z } from "zod";
import { badRequest, notFound } from "../../errors";
import { parse } from "../../parse";
import { refuseDemo, type Actor, type OpsDeps } from "./shared";

const hotelFilter = z.object({ city: cityCode.optional() });

/** Where to stay: the neighbourhoods a trip is weighing up in each city, and the hotels in them. */
export function lodgingOps({ repos, guards, notify }: OpsDeps) {
  return {
    // --- areas ----------------------------------------------------------------------

    async areasInCity(actor: Actor, tripId: string, code: string): Promise<Area[]> {
      await guards.trip(actor, tripId, "viewer");
      return repos.explorer.listAreas(tripId, actor.id, { city: parse(cityCode, code) });
    },

    async createArea(actor: Actor, input: CreateAreaBody): Promise<Area> {
      refuseDemo(actor);
      const body = parse(createAreaBody, input);
      await guards.trip(actor, body.tripId, "editor");
      if (!(await repos.cities.get(body.cityCode))) throw notFound(`City ${body.cityCode}`);
      const id = await repos.explorer.createArea(actor.id, body);
      notify(body.tripId, { kind: "activities" }, actor.id);
      return (await repos.explorer.getArea(body.tripId, actor.id, id))!;
    },

    async patchArea(actor: Actor, areaId: string, input: PatchAreaBody): Promise<Area> {
      refuseDemo(actor);
      const { tripId } = await guards.area(actor, areaId, "editor");
      await repos.explorer.patchArea(areaId, parse(patchAreaBody, input));
      notify(tripId, { kind: "activities" }, actor.id);
      return (await repos.explorer.getArea(tripId, actor.id, areaId))!;
    },

    /** An area with hotels in it stays until they are moved or deleted. */
    async removeArea(actor: Actor, areaId: string): Promise<void> {
      refuseDemo(actor);
      const { tripId } = await guards.area(actor, areaId, "editor");
      const area = await repos.explorer.getArea(tripId, actor.id, areaId);
      if (area && area.hotelCount > 0) throw badRequest(`${area.name} still has hotels. Move or delete them first.`);
      await repos.explorer.deleteArea(areaId);
      notify(tripId, { kind: "activities" }, actor.id);
    },

    /** Viewers can vote. */
    async voteArea(actor: Actor, areaId: string, input: VoteBody): Promise<Area> {
      refuseDemo(actor);
      const { tripId } = await guards.area(actor, areaId, "viewer");
      const { value } = parse(voteBody, input);
      await repos.explorer.voteArea(actor.id, areaId, value);
      notify(tripId, { kind: "activities" }, actor.id);
      return (await repos.explorer.getArea(tripId, actor.id, areaId))!;
    },

    // --- hotels ---------------------------------------------------------------------

    /** The trip's hotels, optionally only one city's. */
    async hotels(actor: Actor, tripId: string, filter: { city?: string } = {}): Promise<Hotel[]> {
      await guards.trip(actor, tripId, "viewer");
      const { city } = parse(hotelFilter, filter);
      return repos.explorer.listHotels(tripId, actor.id, city ? { city } : {});
    },

    async createHotel(actor: Actor, input: CreateHotelBody): Promise<Hotel> {
      refuseDemo(actor);
      const body = parse(createHotelBody, input);
      await guards.trip(actor, body.tripId, "editor");
      const area = await guards.area(actor, body.areaId, "viewer");
      if (area.tripId !== body.tripId) throw notFound("Area");
      const id = await repos.explorer.createHotel(actor.id, body);
      notify(body.tripId, { kind: "activities" }, actor.id);
      return (await repos.explorer.getHotel(body.tripId, actor.id, id))!;
    },

    async patchHotel(actor: Actor, hotelId: string, input: PatchHotelBody): Promise<Hotel> {
      refuseDemo(actor);
      const { tripId } = await guards.hotel(actor, hotelId, "editor");
      const { areaId, ...body } = parse(patchHotelBody, input);
      if (areaId) {
        const [current, target] = await Promise.all([repos.explorer.getHotel(tripId, actor.id, hotelId), repos.explorer.getArea(tripId, actor.id, areaId)]);
        if (!target) throw notFound("Area");
        // Stays point at stops in the hotel's city, so a hotel only moves between areas of that city.
        if (current && current.cityCode !== target.cityCode) throw badRequest("A hotel can only move to another area in the same city");
      }
      await repos.explorer.patchHotel(hotelId, body);
      if (areaId) await repos.explorer.moveHotel(hotelId, areaId);
      notify(tripId, { kind: "trip" }, actor.id);
      return (await repos.explorer.getHotel(tripId, actor.id, hotelId))!;
    },

    /** Removing a hotel also removes it from every stop that shortlisted or booked it. */
    async removeHotel(actor: Actor, hotelId: string): Promise<void> {
      refuseDemo(actor);
      const { tripId } = await guards.hotel(actor, hotelId, "editor");
      await repos.explorer.deleteHotel(hotelId);
      notify(tripId, { kind: "trip" }, actor.id);
    },

    /** Viewers can vote. */
    async voteHotel(actor: Actor, hotelId: string, input: VoteBody): Promise<Hotel> {
      refuseDemo(actor);
      const { tripId } = await guards.hotel(actor, hotelId, "viewer");
      const { value } = parse(voteBody, input);
      await repos.explorer.voteHotel(actor.id, hotelId, value);
      notify(tripId, { kind: "activities" }, actor.id);
      return (await repos.explorer.getHotel(tripId, actor.id, hotelId))!;
    },
  };
}

export type LodgingOps = ReturnType<typeof lodgingOps>;
