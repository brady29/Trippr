import { citySearchQuery, createTownBody, pathQuery, townSearchQuery, type City, type Health, type PathResult, type TownResult } from "@gadaboo/contracts";
import { firstCityCodes } from "@gadaboo/rules";
import { nowIso } from "../ids";
import { foldName } from "../repositories/cities";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app";
import { badRequest, notFound } from "../errors";

export function metaRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, repos } = ctx;

  /** Uptime check: runs one trivial query. */
  app.get("/health", async (_req, reply): Promise<Health> => {
    const ok = await db.ping().catch(() => false);
    reply.status(ok ? 200 : 503);
    return { ok, db: ok ? "up" : "down", dialect: db.dialect };
  });

  /** City search for the add-stop box. */
  app.get("/cities", async (req) => {
    ctx.user(req);
    const { q, limit } = ctx.parse(citySearchQuery, req.query);
    return repos.cities.search(q, limit);
  });

  /**
   * "Not in the list? Look it up": towns and villages by name from OpenStreetMap, for places too small for
   * the world list. One request per search someone asks for, never as they type. Each says which city
   * Gadaboo already has for it (the same name within 10 km), so it isn't added twice.
   */
  app.get("/cities/towns", async (req): Promise<TownResult[]> => {
    ctx.user(req);
    const { q } = ctx.parse(townSearchQuery, req.query);
    const hits = await ctx.places.towns(q);
    const names = await repos.cities.countryNames([...new Set(hits.map((h) => h.countryIso))]);
    return Promise.all(
      hits.map(async (h) => {
        const near = await repos.cities.near(h.lat, h.lon, 10);
        const same = near.find((n) => n.searchName === foldName(h.name) && n.city.countryIso === h.countryIso);
        return { ...h, countryName: names.get(h.countryIso) ?? null, cityCode: same?.city.code ?? null };
      }),
    );
  });

  /** Add a looked-up town as a city (or return the city Gadaboo already has there) so it can be a stop. */
  app.post("/cities", async (req, reply): Promise<City> => {
    const user = ctx.user(req);
    const body = ctx.parse(createTownBody, req.body);
    const near = await repos.cities.near(body.lat, body.lon, 10);
    const same = near.find((n) => n.searchName === foldName(body.name) && n.city.countryIso === body.countryIso) ?? near.find((n) => n.km < 2);
    if (same) return same.city;
    const names = await repos.cities.countryNames([body.countryIso]);
    if (!names.size) throw badRequest(`Gadaboo doesn't have the country ${body.countryIso} yet`);
    // The first free code of the kind its neighbours have; checked in batches, since most short ones are taken.
    let code: string | undefined;
    for (let n = 60; !code && n <= 20_000; n *= 4) {
      const candidates = firstCityCodes(body.name, n);
      const taken = await repos.cities.codesTaken(candidates);
      code = candidates.find((c) => !taken.has(c));
    }
    if (!code) throw badRequest("No free city code is left for that name");
    const city = await repos.cities.createTown({
      code,
      name: body.name,
      countryIso: body.countryIso,
      lat: body.lat,
      lon: body.lon,
      population: body.population ?? null,
      osmId: body.osmId ?? null,
      userId: user.id,
      now: nowIso(),
    });
    if (!city) throw badRequest("Couldn't add that town");
    reply.status(201);
    return city;
  });

  /** Pathfinding over stored train and flight links (stretch). */
  app.get("/paths", async (req): Promise<PathResult> => {
    ctx.user(req);
    const query = ctx.parse(pathQuery, req.query);
    if (query.from === query.to) throw badRequest("Pick two different cities");
    const [from, to] = await Promise.all([repos.cities.get(query.from), repos.cities.get(query.to)]);
    if (!from) throw notFound(`City ${query.from}`);
    if (!to) throw notFound(`City ${query.to}`);
    const { codes, ...result } = await repos.cities.path(query.from, query.to, query.by, query.railOnly);
    const cities = await repos.cities.getMany(codes);
    return { ...result, cities: codes.map((c) => cities.get(c)).filter((c) => c !== undefined) };
  });
}
