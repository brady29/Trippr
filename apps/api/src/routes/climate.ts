import { climateQuery, type ClimateResponse } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { CLIMATE_SOURCE } from "../services/climate/service";

/**
 * What each month is usually like in up to 40 cities at once (a route's stops). Any signed-in member, the demo
 * account too: it is about cities, not about anyone's trip.
 */
export function climateRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/climate", async (req, reply): Promise<ClimateResponse> => {
    ctx.user(req);
    const { cities } = ctx.parse(climateQuery, req.query);
    const { items, pending } = await ctx.climate.forCities(cities);
    // The averages don't change, so a finished answer can stay a day on the device. One with cities still being
    // looked up must not: the browser would keep serving the gap, and those cities would never show their weather.
    reply.header("cache-control", pending.length ? "no-store" : "private, max-age=86400");
    return { items, source: CLIMATE_SOURCE, pending };
  });
}
