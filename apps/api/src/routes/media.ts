import { mediaQuery, type MediaResponse } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";

const idParams = z.object({ id: z.string().min(1) });

/**
 * Photos and clips for up to 20 of a trip's activities at once (the swipe deck
 * asks for the cards it is about to show). Any member, the demo account too.
 */
export function mediaRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/trips/:id/media", async (req, reply): Promise<MediaResponse> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await ctx.guards.trip(user, id, "viewer");
    const { ids } = ctx.parse(mediaQuery, req.query);
    // Cached on the device for an hour: the same cards come round again as people swipe back and forth.
    reply.header("cache-control", "private, max-age=3600");
    return { items: await ctx.media.forActivities(id, ids) };
  });
}
