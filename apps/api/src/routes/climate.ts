import { climateQuery, type ClimateResponse } from "@trippr/contracts";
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
    // The averages don't change; a day on the device is plenty.
    reply.header("cache-control", "private, max-age=86400");
    return { items: await ctx.climate.forCities(cities), source: CLIMATE_SOURCE };
  });
}
