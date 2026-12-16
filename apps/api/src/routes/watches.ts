import { watchBody, type WatchState } from "@gadaboo/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app";
import type { AuthUser } from "../auth";
import { badRequest, notFound } from "../errors";
import { flightHops } from "../services/flights/service";
import { resolveStayPriceSource } from "../services/hotels/provider";
import { buildRouteView } from "../services/route-view";
import { watchState } from "../services/watches";

const idParams = z.object({ id: z.string().min(1) });

/**
 * Price watches (spec feature 12). Anyone on the trip can watch a flight leg
 * or an area's typical stay price, viewers included; each member has their
 * own watch, threshold and target. Notices go out from the daily flight
 * snapshot job and after the stay data loads.
 */
export function watchRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos, guards, flights, config } = ctx;
  const stayPrices = resolveStayPriceSource(config, repos);
  const defaultThresholdPct = Math.round(config.FLIGHT_PRICES_DROP_PCT);

  /** The flight a leg takes and its latest snapshot price, or why it can't be watched. */
  async function legInfo(user: AuthUser, legId: string) {
    const found = await guards.leg(user, legId, "viewer");
    if (!flights.enabled) return { watchable: false, priceCad: null, why: "Flight price tracking is switched off." };
    const stored = await repos.routes.load(found.routeId);
    if (!stored) throw notFound("Route");
    const view = buildRouteView(stored, found.role);
    const hop = flightHops(view).find((h) => h.legId === legId) ?? null;
    if (!hop) return { watchable: false, priceCad: null, why: "I only track prices for flights between two airports." };
    const history = await flights.history(hop, legId, view.trip.travellers ?? 1);
    if (history.status === "past") return { watchable: false, priceCad: null, why: "This flight has left." };
    return { watchable: true, priceCad: history.latest?.priceCad ?? null, why: null };
  }

  const legState = async (user: AuthUser, legId: string, info: Awaited<ReturnType<typeof legInfo>>): Promise<WatchState> =>
    watchState(repos, "leg", legId, user.id, { defaultThresholdPct, priceCad: info.priceCad, priceKind: info.priceCad != null ? "estimate" : null, watchable: info.watchable });

  app.get("/legs/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return legState(user, id, await legInfo(user, id));
  });

  /** Start watching a flight, or change the threshold or target. */
  app.put("/legs/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const body = ctx.parse(watchBody, req.body ?? {});
    const info = await legInfo(user, id);
    if (!info.watchable) throw badRequest(info.why ?? "This flight can't be watched.");
    await repos.watches.set("leg", id, user.id, { thresholdPct: body.thresholdPct ?? defaultThresholdPct, targetCad: body.targetCad ?? null, baselineCad: info.priceCad });
    return legState(user, id, info);
  });

  app.delete("/legs/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const info = await legInfo(user, id);
    await repos.watches.remove("leg", id, user.id);
    return legState(user, id, info);
  });

  /** An area's price now: its typical price from Inside Airbnb, unless a hotel provider is set up. */
  async function areaInfo(user: AuthUser, areaId: string) {
    await guards.area(user, areaId, "viewer");
    const card = await repos.stay.areaCard(areaId);
    if (!card) throw notFound("Area");
    const quote = await stayPrices.quote({ areaId, cityCode: card.cityCode });
    return { priceCad: quote?.priceCad ?? null, priceKind: quote ? quote.kind : null };
  }

  const areaState = async (user: AuthUser, areaId: string, info: Awaited<ReturnType<typeof areaInfo>>): Promise<WatchState> =>
    watchState(repos, "area", areaId, user.id, { defaultThresholdPct, priceCad: info.priceCad, priceKind: info.priceKind, watchable: info.priceCad != null });

  app.get("/areas/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    return areaState(user, id, await areaInfo(user, id));
  });

  app.put("/areas/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const body = ctx.parse(watchBody, req.body ?? {});
    const info = await areaInfo(user, id);
    if (info.priceCad == null) throw badRequest("There's no typical price for this area yet, so there's nothing to watch.");
    await repos.watches.set("area", id, user.id, { thresholdPct: body.thresholdPct ?? defaultThresholdPct, targetCad: body.targetCad ?? null, baselineCad: info.priceCad });
    return areaState(user, id, info);
  });

  app.delete("/areas/:id/watch", async (req): Promise<WatchState> => {
    const user = ctx.user(req);
    const { id } = ctx.parse(idParams, req.params);
    const info = await areaInfo(user, id);
    await repos.watches.remove("area", id, user.id);
    return areaState(user, id, info);
  });
}
