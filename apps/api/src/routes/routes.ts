import type { AddStopBody, PatchRouteBody, PatchStopBody, PlanBody, ReorderBody, RouteView, SetNightsBody, StopLibrary } from "@trippr/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { routeToIcs, routeToText } from "../services/export";
import type { AtVersion } from "../services/trip-ops";
import { unchecked, uncheckedQuery } from "./body";

const idParams = z.object({ id: z.string().min(1) });
const planParams = z.object({ id: z.string().min(1), activityId: z.string().min(1) });

/** Routes, their stops and what is planned at them, over HTTP. The rules live in the trip operations. */
export function routeRoutes(app: FastifyInstance, ctx: AppContext) {
  const { routes } = ctx.ops;

  /** Stops, cities, planned activities, computed dates and checks. */
  app.get("/routes/:id", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.get(user, id);
  });

  /** Rename, tags, isCurrent. */
  app.patch("/routes/:id", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.patch(user, id, unchecked<PatchRouteBody>(req));
  });

  app.delete("/routes/:id", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await routes.remove(user, id);
    reply.status(204);
  });

  /** Query 2: each stop's shared city library, with planned flags and votes. */
  app.get("/routes/:id/library", async (req): Promise<StopLibrary[]> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.library(user, id);
  });

  /** Add a stop { cityCode, nights, position }. */
  app.post("/routes/:id/stops", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const view = await routes.addStop(user, id, unchecked<AddStopBody>(req));
    reply.status(201);
    return view;
  });

  /** Reorder: { stopIds: [...], version }. */
  app.put("/routes/:id/order", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.reorder(user, id, unchecked<ReorderBody>(req));
  });

  /** Nights for several stops at once: { nights: [{ stopId, nights }], version }. */
  app.put("/routes/:id/nights", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.setNights(user, id, unchecked<SetNightsBody>(req));
  });

  /** Nights, travel mode, travel note, notes. */
  app.patch("/stops/:id", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.patchStop(user, id, unchecked<PatchStopBody>(req));
  });

  app.delete("/stops/:id", async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return routes.removeStop(user, id, uncheckedQuery<AtVersion>(req));
  });

  /** Plan an activity at a stop. Idempotent, so it needs no version. */
  app.put("/stops/:id/plans/:activityId", async (req) => {
    const user = ctx.user(req);
    const { id, activityId } = ctx.parse(planParams, req.params);
    return routes.plan(user, id, activityId, unchecked<PlanBody>(req));
  });

  app.delete("/stops/:id/plans/:activityId", async (req) => {
    const user = ctx.user(req);
    const { id, activityId } = ctx.parse(planParams, req.params);
    return routes.unplan(user, id, activityId);
  });

  // --- export (stretch) --------------------------------------------------------

  const filename = (v: RouteView, ext: string) =>
    `${`${v.trip.name}-${v.route.name}`.replace(/[^\w-]+/g, "-").toLowerCase()}.${ext}`;

  app.get("/routes/:id/export.txt", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const v = await routes.get(user, id);
    reply
      .header("content-type", "text/plain; charset=utf-8")
      .header("content-disposition", `attachment; filename="${filename(v, "txt")}"`);
    return routeToText(v);
  });

  app.get("/routes/:id/export.ics", async (req, reply) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const v = await routes.get(user, id);
    reply
      .header("content-type", "text/calendar; charset=utf-8")
      .header("content-disposition", `attachment; filename="${filename(v, "ics")}"`);
    return routeToIcs(v);
  });
}
