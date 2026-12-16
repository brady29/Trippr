import { exploreQuery, hasRole, type AddSavedResult, type ExploreResponse, type SavedResponse } from "@gadaboo/contracts";
import { distanceKm } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { forbidden, notFound } from "../errors";
import { newId, nowIso } from "../ids";
import { boxAround, mapRepository } from "../repositories/map";

const idParams = z.object({ id: z.string().min(1) });
const savedParams = z.object({ id: z.string().min(1), activityId: z.string().min(1) });

/** How many places in the box are read before the nearest are kept. */
const EXPLORE_READ_CAP = 400;

/**
 * The Map tab's Explore layer and each member's Saved places (docs/mindtrip-features-spec.md, feature 9).
 */
export function mapRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards } = ctx;
  const map = mapRepository(ctx.db);

  /**
   * Catalogue places around a point that are not ideas in this trip yet: ?lat=&lon=&km=&tags=&limit= (60 at most).
   * Viewers can explore. Search can't leave out the trip's own ideas, so the map asks here instead.
   */
  app.get("/trips/:id/explore", async (req): Promise<ExploreResponse> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const params = ctx.parse(exploreQuery, req.query);
    const rows = await map.explore(id, boxAround(params.lat, params.lon, params.km), params.tags ?? null, EXPLORE_READ_CAP);
    const near = rows
      .map((r) => ({ ...r, km: distanceKm({ lat: params.lat, lon: params.lon }, r) }))
      .filter((r) => r.km <= params.km)
      .sort((a, b) => a.km - b.km || a.id.localeCompare(b.id));
    const kept = near.slice(0, params.limit);
    const cards = kept.length ? await repos.activities.list(id, user.id, { ids: kept.map((r) => r.id) }) : [];
    const byId = new Map(cards.map((a) => [a.id, a]));
    return { places: kept.map((r) => byId.get(r.id)).filter((a) => a !== undefined), truncated: near.length > kept.length };
  });

  /** Your saved places, from every trip you are in, newest first. */
  app.get("/me/saved", async (req): Promise<SavedResponse> => {
    const user = ctx.user(req);
    return { places: await map.saved(user.id) };
  });

  /** Save a place (a heart on the map's pin card). Anyone who can see it can save it to their own list. */
  app.put("/activities/:id/save", { config: { demoMessage: "The demo account can't save places" } }, async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    if (!(await map.saveRole(id, user.id))) throw notFound("Activity");
    const savedAt = await map.save(user.id, id, nowIso());
    return { id, saved: true, savedAt };
  });

  app.delete("/activities/:id/save", { config: { demoMessage: "The demo account can't save places" } }, async (req) => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    if (!(await map.saveRole(id, user.id))) throw notFound("Activity");
    await map.unsave(user.id, id);
    return { id, saved: false };
  });

  /**
   * Add one of your saved places to this trip. A place the trip already has (a catalogue place, or the trip's own
   * idea) gets your up-vote, which makes it one of the group's ideas, as "Add to ideas" does elsewhere. A place from
   * another trip is copied in as a new idea, which needs the editor role.
   */
  app.post("/trips/:id/saved/:activityId", async (req, reply): Promise<AddSavedResult> => {
    const user = ctx.user(req);
    const { id, activityId } = ctx.parse(savedParams, req.params);
    const { role } = await guards.trip(user, id, "viewer");
    if (!(await map.saveRole(activityId, user.id))) throw notFound("Activity");
    if (await map.inTrip(activityId, id)) {
      await repos.activities.vote(user.id, activityId, 1);
      ctx.notify(id, { kind: "activities" }, user.id);
      return { activity: (await repos.activities.get(id, user.id, activityId))!, outcome: "voted" };
    }
    if (!hasRole(role, "editor")) throw forbidden("This needs the editor role on the trip");
    const copyId = newId("act");
    await map.copy(activityId, id, copyId, user.id, nowIso());
    const activity = await repos.activities.get(id, user.id, copyId);
    if (!activity) throw notFound("Activity");
    ctx.notify(id, { kind: "activities" }, user.id);
    reply.status(201);
    return { activity, outcome: "copied" };
  });
}
