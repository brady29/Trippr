import { travelMatrixQuery, travelOptionsQuery, type TravelMatrixResult, type TravelOptionsResult } from "@gadaboo/contracts";
import { quoteLeg, type PlaceFacts } from "@gadaboo/rules";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { badRequest, notFound } from "../errors";
import { loadLegEvidence, toPlaceFacts } from "../services/leg-evidence";

export function travelRoutes(app: FastifyInstance, ctx: AppContext) {
  const { repos } = ctx;

  /**
   * What the browser needs to work out door-to-door times between every pair
   * of a route's cities (rules: travelTimes): each city's facts and the
   * stored links among them. Used by "Suggest a better order".
   */
  app.get("/travel-matrix", async (req): Promise<TravelMatrixResult> => {
    ctx.user(req);
    const { codes } = ctx.parse(travelMatrixQuery, req.query);
    const [places, links] = await Promise.all([repos.travel.places(codes), repos.travel.links(codes)]);
    return { places: places.map(toPlaceFacts), links };
  });

  /**
   * Recommended ways between two places, from the Leg estimate: stored Links and, with a date, a recent Live fare
   * as Evidence, otherwise the formula for flying, high-speed rail, trains, buses and a rental car, ranked by the
   * chosen priority. Flights are in the given Cabin.
   */
  app.get("/travel-options", async (req): Promise<TravelOptionsResult> => {
    ctx.user(req);
    const q = ctx.parse(travelOptionsQuery, req.query);
    if (q.from === q.to) throw badRequest("Pick two different places");
    const places = await repos.travel.places([q.from, q.to]);
    const facts = (code: string): PlaceFacts => {
      const p = places.find((x) => x.code === code);
      if (!p) throw notFound(`City ${code}`);
      return toPlaceFacts(p);
    };
    const from = facts(q.from);
    const to = facts(q.to);
    const evidence = await loadLegEvidence(repos.travel, [{ from: q.from, to: q.to }], { date: q.date ?? null });
    const quote = quoteLeg(from, to, { travellers: q.travellers, cabin: q.cabin, priority: q.priority, evidence: evidence(q.from, q.to), ownCar: q.ownCar });
    return {
      from: { code: from.code, name: from.name, countryIso: from.countryIso ?? "" },
      to: { code: to.code, name: to.name, countryIso: to.countryIso ?? "" },
      distanceKm: quote.km,
      priority: q.priority,
      travellers: q.travellers,
      options: quote.options,
    };
  });
}
