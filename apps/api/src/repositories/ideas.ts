import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum } from "./util";

export interface IdeaCity {
  code: string;
  name: string;
  lat: number;
  lon: number;
  population: number | null;
  countryIso: string | null;
  /** Ideas the trip already has in this city. */
  ideas: number;
  /** How many of those are picks (seed/picks/); none when left out. */
  picks?: number;
}

/** A place a trip already has in a city. */
export interface KnownPlace {
  title: string;
  mapsQuery: string | null;
  lat: number | null;
  lon: number | null;
}

export interface PickDetails {
  id: string;
  pickId: string;
  costCad: number | null;
  mapsQuery: string;
  overtureId: string | null;
}

/** Ideas looked up on demand for cities the catalogue doesn't cover. */
export function ideasRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    async cities(tripId: string, codes: string[]): Promise<IdeaCity[]> {
      const rows = await db.query<Record<string, unknown>>(q("ideas/cities"), { tripId, codes }, { readOnly: true });
      return rows.map((r) => ({
        code: String(r.code),
        name: String(r.name),
        lat: num(r.lat),
        lon: num(r.lon),
        population: optNum(r.population),
        countryIso: (r.countryIso as string | null) ?? null,
        ideas: num(r.ideas),
        picks: num(r.picks ?? 0),
      }));
    },
    /** Which of these activity ids exist already (a sight near two of the trip's cities is added once). */
    async existing(ids: string[]): Promise<Set<string>> {
      if (!ids.length) return new Set();
      const rows = await db.query<{ id: string }>(q("ideas/existing"), { ids }, { readOnly: true });
      return new Set(rows.map((r) => r.id));
    },
    /** What the trip already has in these cities: titles, Maps queries and pins. */
    async known(tripId: string, codes: string[]): Promise<Map<string, KnownPlace[]>> {
      const rows = await db.query<Record<string, unknown>>(q("ideas/known"), { tripId, codes }, { readOnly: true });
      const out = new Map<string, KnownPlace[]>();
      for (const r of rows) {
        const city = String(r.city);
        out.set(city, [
          ...(out.get(city) ?? []),
          { title: String(r.title ?? ""), mapsQuery: (r.mapsQuery as string | null) ?? null, lat: optNum(r.lat), lon: optNum(r.lon) },
        ]);
      }
      return out;
    },
    /** Picks just added: entry prices, Maps queries and their sources. */
    async pickDetails(rows: PickDetails[], now: string, version: string) {
      if (!rows.length) return;
      await db.query(q("ideas/picks-details"), { rows, now, today: now.slice(0, 10), version });
      const pinned = rows.filter((r) => r.overtureId);
      if (pinned.length) await db.query(q("ideas/picks-overture"), { rows: pinned, now });
    },
    async markLive(ids: string[], source: string) {
      if (ids.length) await db.query(q("ideas/mark-live"), { ids, source });
    },
    async tried(key: string): Promise<boolean> {
      const [row] = await db.query<{ id: string }>(q("explorer/marker-get"), { id: key }, { readOnly: true });
      return Boolean(row);
    },
    async markTried(key: string, now: string) {
      await db.query(q("explorer/marker-set"), { id: key, now });
    },
  };
}
