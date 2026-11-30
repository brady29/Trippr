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
      }));
    },
    /** Which of these activity ids exist already (a sight near two of the trip's cities is added once). */
    async existing(ids: string[]): Promise<Set<string>> {
      if (!ids.length) return new Set();
      const rows = await db.query<{ id: string }>(q("ideas/existing"), { ids }, { readOnly: true });
      return new Set(rows.map((r) => r.id));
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
