import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { foldName } from "../repositories/cities";
import { loadWorld, type WorldResult } from "./world";
import { fillCityCoords } from "./city-coords";
import { cypher } from "../repositories/queries";
import type { GraphClient } from "./graph";

interface SeedCountry {
  iso: string;
  name: string;
  color?: string;
  visaRule?: unknown;
  /** IANA time zone used by every city in the country unless the city says otherwise. */
  tz?: string;
}
interface SeedCity {
  code: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  kind?: string;
  /** Only for countries with more than one time zone. */
  tz?: string;
}
interface SeedActivity {
  /** What to search on Google Maps to find this place. */
  mapsQuery?: string;
  id: string;
  city: string;
  title: string;
  tags?: string[];
  when?: unknown;
  url?: string;
  costCad?: number;
}
interface SeedLink {
  from: string;
  to: string;
  mode: string;
  minutes?: number;
  costCad?: number;
  note?: string;
  source?: string;
  asOf?: string;
  bothWays?: boolean;
}
interface SeedStop {
  city: string;
  nights: number;
  arriveMode?: string;
  arriveNote?: string;
  notes?: string;
  plans?: string[];
}
interface SeedRoute {
  id: string;
  name: string;
  tags?: string[];
  isCurrent?: boolean;
  stops: SeedStop[];
}
interface SeedTrip {
  id: string;
  name: string;
  startDate: string;
  homeCity?: string;
  travellers?: number;
  routes: string[];
}
/** seed/demo-trip.json: the made-up trip the public demo opens, with its own people, activities and routes. */
interface SeedDemoTrip {
  id: string;
  name: string;
  startDate: string;
  homeCity?: string;
  travellers?: number;
  members: { id: string; name: string; role: "owner" | "editor" | "viewer" }[];
  activities: SeedActivity[];
  routes: SeedRoute[];
}

/** The made-up trip behind the public demo sign-in; DEMO_TRIP_ID names it. */
export const DEMO_SEED_FILE = "demo-trip.json";

export interface SeedOptions {
  seedDir: string;
  /** Re-create seeded routes even when the trip already exists. */
  forceRoutes?: boolean;
  /** Token for the one-time owner invite; random when omitted. */
  ownerInviteToken?: string;
  now?: () => string;
  /** Also load seed/world/ (every country, about 11,000 cities, airports); on by default. */
  world?: boolean;
}

export interface SeedResult {
  tripId: string;
  tripCreated: boolean;
  routesSeeded: string[];
  counts: { countries: number; cities: number; activities: number; links: number };
  /** The world data: whether it was loaded this time (it's skipped when that version is already in), and its size. */
  world: WorldResult | null;
  ownerInvite?: { token: string; expiresAt: string };
  /** The made-up demo trip, when seed/demo-trip.json is there. */
  demo?: { tripId: string; tripCreated: boolean };
}

const readJson = <T>(dir: string, file: string): T => JSON.parse(readFileSync(join(dir, file), "utf8")) as T;
const json = (value: unknown) => (value == null ? null : JSON.stringify(value));

/**
 * Load the sample trip (made up: this repository is public) from seed/*.json with idempotent MERGE statements.
 * Reference data (countries, cities, activities, links) is refreshed on every
 * run; the trip and its routes are only created once, so re-running the seed
 * never overwrites what the group has edited.
 */
export async function seedDatabase(db: GraphClient, options: SeedOptions): Promise<SeedResult> {
  const now = options.now ?? (() => new Date().toISOString());
  const q = (name: string) => cypher(`seed/${name}`, db.dialect);
  const dir = options.seedDir;

  const countries = readJson<SeedCountry[]>(dir, "countries.json");
  const cities = readJson<SeedCity[]>(dir, "cities.json");
  const activities = readJson<SeedActivity[]>(dir, "activities.json");
  const { links } = readJson<{ links: SeedLink[] }>(dir, "links.json");
  const trip = readJson<SeedTrip>(dir, "trip.json");

  await db.query(q("country"), {
    countries: countries.map((c) => ({ iso: c.iso, name: c.name, color: c.color ?? null, visaRule: json(c.visaRule), tz: c.tz ?? null })),
  });
  await db.query(q("city"), {
    cities: cities.map((c) => ({ ...c, kind: c.kind ?? "city", tz: c.tz ?? null, population: null, searchName: foldName(c.name) })),
  });
  const world = options.world === false ? null : await loadWorld(db, { seedDir: dir, now });
  // A city with no coordinates would have no place on the map: take them from GeoNames by name and country.
  await fillCityCoords(db, { seedDir: dir });
  const edges = links.flatMap((l) => {
    const edge = {
      from: l.from,
      to: l.to,
      mode: l.mode,
      minutes: l.minutes ?? null,
      costCad: l.costCad ?? null,
      note: l.note ?? null,
      source: l.source ?? null,
      asOf: l.asOf ?? null,
    };
    return l.bothWays ? [edge, { ...edge, from: l.to, to: l.from }] : [edge];
  });
  await db.query(q("link"), { links: edges });

  const stamp = now();
  const [tripRow] = await db.query<{ created: boolean }>(q("trip"), {
    id: trip.id,
    name: trip.name,
    startDate: trip.startDate,
    homeCity: trip.homeCity ?? null,
    travellers: trip.travellers ?? 1,
    now: stamp,
  });
  const tripCreated = Boolean(tripRow?.created);

  await seedActivities(db, trip.id, activities);

  /**
   * Routes are created with the trip. Sample routes added to seed/ later are
   * created once on an existing trip too (and flagged so the explorer
   * migration gives them idea legs), but never re-created after someone
   * deletes them, and existing routes are never touched.
   */
  const routesSeeded: string[] = [];
  for (const file of trip.routes) {
    const route = readJson<SeedRoute>(dir, file);
    const marker = `seed-route:${route.id}`;
    const [state] = await db.query<{ present: boolean; marked: boolean }>(q("route-state"), { id: route.id, marker });
    const addLater = !tripCreated && !options.forceRoutes && !state?.present && !state?.marked;
    if (tripCreated || options.forceRoutes || addLater) {
      await seedRoute(db, trip.id, route, stamp);
      routesSeeded.push(route.id);
      if (addLater) await db.query(q("route-needs-legs"), { id: route.id });
    }
    await db.query(cypher("explorer/marker-set", db.dialect), { id: marker, now: stamp });
  }

  const expiresAt = new Date(Date.parse(stamp) + 30 * 86_400_000).toISOString();
  const [invite] = await db.query<{ token: string; expiresAt: string }>(q("owner-invite"), {
    tripId: trip.id,
    token: options.ownerInviteToken ?? randomBytes(18).toString("base64url"),
    now: stamp,
    expiresAt,
  });

  const demo = existsSync(join(dir, DEMO_SEED_FILE)) ? await seedDemoTrip(db, readJson<SeedDemoTrip>(dir, DEMO_SEED_FILE), stamp) : undefined;

  return {
    tripId: trip.id,
    tripCreated,
    routesSeeded,
    counts: { countries: countries.length, cities: cities.length, activities: activities.length, links: edges.length },
    world,
    ...(invite ? { ownerInvite: invite } : {}),
    ...(demo ? { demo } : {}),
  };
}

async function seedActivities(db: GraphClient, tripId: string, activities: SeedActivity[]) {
  await db.query(cypher("seed/activity", db.dialect), {
    tripId,
    activities: activities.map((a) => ({
      id: a.id,
      city: a.city,
      title: a.title,
      tags: a.tags ?? [],
      when: json(a.when),
      url: a.url ?? null,
      costCad: a.costCad ?? null,
      mapsQuery: a.mapsQuery ?? null,
    })),
  });
}

async function seedRoute(db: GraphClient, tripId: string, route: SeedRoute, now: string) {
  const shortId = route.id.replace(/^route-/, "");
  await db.query(cypher("seed/route", db.dialect), {
    tripId,
    id: route.id,
    name: route.name,
    tags: route.tags ?? [],
    isCurrent: route.isCurrent ?? false,
    now,
    stops: route.stops.map((s, i) => ({
      id: `stop-${shortId}-${String(i + 1).padStart(2, "0")}`,
      order: i,
      city: s.city,
      nights: s.nights,
      arriveMode: s.arriveMode ?? "flight",
      arriveNote: s.arriveNote ?? null,
      notes: s.notes ?? null,
      plans: s.plans ?? [],
    })),
  });
}

/**
 * The made-up trip anyone can open from the public demo. It is created once, with invented people and its own
 * activities and routes, so it never shares a node with another trip. Its routes get idea legs from the
 * explorer migration, which runs after the seed.
 */
async function seedDemoTrip(db: GraphClient, demo: SeedDemoTrip, now: string) {
  const q = (name: string) => cypher(`seed/${name}`, db.dialect);
  const [row] = await db.query<{ created: boolean }>(q("sample-trip"), {
    id: demo.id,
    name: demo.name,
    startDate: demo.startDate,
    homeCity: demo.homeCity ?? null,
    travellers: demo.travellers ?? demo.members.length,
    now,
  });
  const tripCreated = Boolean(row?.created);
  await seedActivities(db, demo.id, demo.activities);
  if (tripCreated) {
    await db.query(q("sample-member"), { tripId: demo.id, members: demo.members, now });
    for (const route of demo.routes) {
      await seedRoute(db, demo.id, route, now);
      await db.query(q("route-needs-legs"), { id: route.id });
    }
  }
  return { tripId: demo.id, tripCreated };
}

export { migrateGraphExplorer } from "./explorer-migration";
