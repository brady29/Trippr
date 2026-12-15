import type { ClimateMonth } from "@gadaboo/rules";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

export interface CachedClimate {
  months: ClimateMonth[];
  key: string;
  fetchedAt: string;
}

/** Monthly climate averages per city: (:ClimateCache {id: cityCode, months (JSON), key, fetchedAt}). */
export function climateRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    async cached(codes: string[]): Promise<Map<string, CachedClimate>> {
      const rows = await db.query<{ id: string; months: string; key: string; fetchedAt: string }>(q("climate/cache-get"), { ids: codes }, { readOnly: true });
      const out = new Map<string, CachedClimate>();
      for (const r of rows) {
        try {
          out.set(String(r.id), { months: JSON.parse(r.months) as ClimateMonth[], key: String(r.key), fetchedAt: String(r.fetchedAt) });
        } catch {
          // A broken entry is looked up again.
        }
      }
      return out;
    },
    async save(code: string, months: ClimateMonth[], key: string, now: string): Promise<void> {
      await db.query(q("climate/cache-set"), { id: code, months: JSON.stringify(months), key, now });
    },
  };
}
