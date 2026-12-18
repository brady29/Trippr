import {
  cityCode,
  tripQuery,
  type ActivityFacets,
  type ActivityPage,
  type ActivityPageQuery,
  type CommentBody,
  type CreateActivityBody,
  type LibraryActivity,
  type PatchActivityBody,
  type PlaceBody,
  type PlaceLookupResult,
  type VoteBody,
} from "@trippr/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { unchecked, uncheckedQuery } from "./body";

const idParams = z.object({ id: z.string().min(1) });

/** The trip's shared ideas over HTTP. The rules live in the trip operations. */
export function activityRoutes(app: FastifyInstance, ctx: AppContext) {
  const { activities } = ctx.ops;

  /** Every activity in the trip, for the library screen. */
  app.get("/trips/:id/activities", async (req): Promise<LibraryActivity[]> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.list(user, id);
  });

  /**
   * The whole library, catalogue included, filtered and paged: ?scope=all|mine|catalogue&city=&tag=&category=
   * &q=&source=&minScore=&maxRank=&fixedDates=&sort=relevance|score|title&offset=&limit= (50 by default).
   */
  app.get("/trips/:id/activities/page", async (req): Promise<ActivityPage> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.page(user, id, uncheckedQuery<ActivityPageQuery>(req));
  });

  /** What the filter menus offer and the library's headline numbers. */
  app.get("/trips/:id/activities/facets", async (req): Promise<ActivityFacets> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.facets(user, id);
  });

  /** The shared library for one city. */
  app.get("/cities/:code/activities", async (req): Promise<LibraryActivity[]> => {
    const user = ctx.user(req);
    const { code } = ctx.parse(z.object({ code: cityCode }), req.params);
    const { tripId } = ctx.parse(tripQuery, req.query);
    return activities.inCity(user, tripId, code);
  });

  /** Create an activity once; it shows up in every route that stops in its city. */
  app.post("/activities", async (req, reply) => {
    const user = ctx.user(req);
    const activity = await activities.create(user, unchecked<CreateActivityBody>(req));
    reply.status(201);
    return activity;
  });

  /** Edit an activity everywhere it appears. */
  app.patch("/activities/:id", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.patch(user, id, unchecked<PatchActivityBody>(req));
  });

  /** Find the activity's pin from its name and city (OpenStreetMap). */
  app.post("/activities/:id/lookup", async (req): Promise<PlaceLookupResult> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.lookup(user, id);
  });

  /** Put the pin somewhere by hand: { lat, lon }, { link } (Google or Apple Maps) or { clear: true }. */
  app.patch("/activities/:id/place", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.place(user, id, unchecked<PlaceBody>(req));
  });

  /** Delete an activity everywhere: unplans it from every route and drops its votes and comments. */
  app.delete("/activities/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await activities.remove(user, id);
    reply.status(204);
  });

  /** { value: 1 or -1 }; 0 clears your vote. Viewers can vote. */
  app.put("/activities/:id/vote", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.vote(user, id, unchecked<VoteBody>(req));
  });

  app.get("/activities/:id/comments", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return activities.comments(user, id);
  });

  app.post("/activities/:id/comments", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const comments = await activities.comment(user, id, unchecked<CommentBody>(req));
    reply.status(201);
    return comments;
  });
}
