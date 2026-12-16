import { nearbyQuery, type NearbyResponse } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import { createNearby } from "../services/nearby/service";
import { createWeather } from "../services/nearby/weather";

const idParams = z.object({ id: z.string().min(1) });

export interface NearbyRouteOptions {
  /** A fake fetch for the forecast (tests); used only with NEARBY_WEATHER=on. */
  weatherFetch?: typeof fetch | undefined;
}

/**
 * "Near you now" on the Today page. Any member, the demo account too (it only reads).
 *
 * Privacy: the location in the query string is used for this answer only. It is not stored, not logged (the request
 * log drops this route's query string, see log-redact.ts), and not sent to Gemini.
 */
export function nearbyRoutes(app: FastifyInstance, ctx: AppContext, options: NearbyRouteOptions = {}) {
  const { config, guards, repos } = ctx;
  const weather = createWeather({
    enabled: (config.NEARBY_WEATHER ?? (config.NODE_ENV === "test" ? "off" : "on")) === "on",
    fetchImpl: options.weatherFetch ?? fetch,
    userAgent: config.GEOCODER_USER_AGENT,
    log: ctx.log,
  });
  const nearby = createNearby({ repos, weather });

  /** GET /trips/:id/nearby?lat=&lon=&at=: up to 6 places within 1.5 km (5 km when fewer than 3), best first. */
  app.get("/trips/:id/nearby", async (req, reply): Promise<NearbyResponse> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    await guards.trip(user, id, "viewer");
    const params = ctx.parse(nearbyQuery, req.query);
    // An answer about where someone is stays on their device only, and never in a shared cache.
    reply.header("cache-control", "private, no-store");
    return nearby.find(id, user.id, params);
  });
}
