import {
  cityCode,
  graphQuery,
  hubSearchQuery,
  tripQuery,
  type Area,
  type CreateAreaBody,
  type CreateHotelBody,
  type CreateLegBody,
  type GraphJSON,
  type Hotel,
  type Hub,
  type LegPrivate,
  type PatchAreaBody,
  type PatchHotelBody,
  type PatchLegBody,
  type RouteView,
  type StayBody,
  type VoteBody,
} from "@trippr/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { badRequest, notFound } from "../errors";
import { buildGraph, graphEtag, neighbourhood } from "../services/graph";
import type { AtVersion } from "../services/trip-ops";
import { unchecked, uncheckedQuery } from "./body";

const idParams = z.object({ id: z.string().min(1) });
const stayParams = z.object({ id: z.string().min(1), hotelId: z.string().min(1) });

/** The trip graph, tickets, hotels and where to stay, over HTTP. The writes' rules live in the trip operations. */
export function explorerRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards } = ctx;
  const { routes, lodging } = ctx.ops;

  // --- graph ------------------------------------------------------------------

  /** GraphJSON for the trip, one route or one city, with an ETag so refetches are cheap. */
  app.get("/trips/:id/graph", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const query = ctx.parse(graphQuery, req.query);
    if (query.scope === "city" && !query.city) throw badRequest("A city scope needs ?city=");
    if (query.routeId) {
      const route = await guards.route(user, query.routeId, "viewer");
      if (route.tripId !== id) throw notFound("Route");
    }
    const graph = await buildGraph(repos, {
      tripId: id,
      userId: user.id,
      scope: query.scope,
      routeId: query.routeId ?? null,
      city: query.city ?? null,
      types: query.types,
    });
    if (!graph) throw notFound("Trip");
    const etag = graphEtag(graph);
    reply.header("etag", etag).header("cache-control", "private, max-age=0, must-revalidate");
    // Fastify only sends an empty async response for 204, so a 304 is sent explicitly.
    if (req.headers["if-none-match"] === etag) return reply.status(304).send();
    return graph satisfies GraphJSON;
  });

  /** Expand one node: its one-hop neighbourhood in the trip graph (G5). */
  app.get("/trips/:id/graph/nodes/:nodeId/neighbours", async (req): Promise<GraphJSON> => {
    const user = ctx.user(req);
    const { id, nodeId } = ctx.parse(z.object({ id: z.string().min(1), nodeId: z.string().min(1).max(120) }), req.params);
    await guards.trip(user, id, "viewer");
    const { limit } = ctx.parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    const graph = await buildGraph(repos, { tripId: id, userId: user.id, scope: "trip" });
    if (!graph) throw notFound("Trip");
    const near = neighbourhood(graph, nodeId, limit);
    if (!near) throw notFound("Node");
    return near;
  });

  // --- hubs -------------------------------------------------------------------

  /** Station and airport search for the leg form. */
  app.get("/hubs", async (req): Promise<Hub[]> => {
    ctx.user(req);
    const query = ctx.parse(hubSearchQuery, req.query);
    return repos.explorer.searchHubs(query);
  });

  // --- legs (route-structure writes) ---------------------------------------------

  app.post("/stops/:id/legs", async (req, reply): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const view = await routes.addLeg(user, id, unchecked<CreateLegBody>(req));
    reply.status(201);
    return view;
  });

  /** A ticket home after the last stop. A booked one fixes the home date. */
  app.post("/routes/:id/home-legs", async (req, reply): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const view = await routes.addHomeLeg(user, id, unchecked<CreateLegBody>(req));
    reply.status(201);
    return view;
  });

  app.patch("/legs/:id", async (req): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.patchLeg(user, id, unchecked<PatchLegBody>(req));
  });

  app.delete("/legs/:id", async (req): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.removeLeg(user, id, uncheckedQuery<AtVersion>(req));
  });

  /** Booking reference and seat: editors and the owner only. */
  app.get("/legs/:id/private", async (req): Promise<LegPrivate> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.legPrivate(user, id);
  });

  // --- stays (route-structure writes) ----------------------------------------

  /** Shortlist, choose or book a hotel for a stop. One chosen or booked hotel per stop. */
  app.put("/stops/:id/stays/:hotelId", async (req): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id, hotelId } = ctx.parse(stayParams, req.params);
    return routes.setStay(user, id, hotelId, unchecked<StayBody>(req));
  });

  app.delete("/stops/:id/stays/:hotelId", async (req): Promise<RouteView> => {
    const user = ctx.user(req);
    const { id, hotelId } = ctx.parse(stayParams, req.params);
    return routes.removeStay(user, id, hotelId, uncheckedQuery<AtVersion>(req));
  });

  // --- areas ----------------------------------------------------------------

  app.get("/cities/:code/areas", async (req): Promise<Area[]> => {
    const user = ctx.user(req);
    const { code } = ctx.parse(z.object({ code: cityCode }), req.params);
    const { tripId } = ctx.parse(tripQuery, req.query);
    return lodging.areasInCity(user, tripId, code);
  });

  app.post("/areas", async (req, reply): Promise<Area> => {
    const user = ctx.user(req);
    const area = await lodging.createArea(user, unchecked<CreateAreaBody>(req));
    reply.status(201);
    return area;
  });

  app.patch("/areas/:id", async (req): Promise<Area> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return lodging.patchArea(user, id, unchecked<PatchAreaBody>(req));
  });

  app.delete("/areas/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await lodging.removeArea(user, id);
    reply.status(204);
  });

  app.put("/areas/:id/vote", async (req): Promise<Area> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return lodging.voteArea(user, id, unchecked<VoteBody>(req));
  });

  // --- hotels -----------------------------------------------------------------

  app.get("/trips/:id/hotels", async (req): Promise<Hotel[]> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return lodging.hotels(user, id, uncheckedQuery<{ city?: string }>(req));
  });

  app.post("/hotels", async (req, reply): Promise<Hotel> => {
    const user = ctx.user(req);
    const hotel = await lodging.createHotel(user, unchecked<CreateHotelBody>(req));
    reply.status(201);
    return hotel;
  });

  app.patch("/hotels/:id", async (req): Promise<Hotel> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return lodging.patchHotel(user, id, unchecked<PatchHotelBody>(req));
  });

  app.delete("/hotels/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await lodging.removeHotel(user, id);
    reply.status(204);
  });

  app.put("/hotels/:id/vote", async (req): Promise<Hotel> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return lodging.voteHotel(user, id, unchecked<VoteBody>(req));
  });
}
