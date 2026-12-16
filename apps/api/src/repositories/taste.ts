import type { GraphClient } from "../db/graph";
import type { MediaPlace } from "./media";
import { cypher } from "./queries";
import { num, optNum, str } from "./util";

/** A catalogue place as the taste quiz uses it (a "this or that" side, or a pick the recommender reads). */
export interface TastePlaceRow extends MediaPlace {
  cityCode: string | null;
  cityName: string | null;
  tags: string[];
}

export interface PairCandidate {
  id: string;
  title: string;
  category: string;
  rank: number;
  cityCode: string;
  cityName: string;
  hasQid: boolean;
}

/** Each person's taste quiz, stored as User.tasteJson (spec feature 6). The service parses and checks it. */
export function tasteRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async get(userId: string): Promise<string | null> {
      const [row] = await db.query<{ json: unknown }>(q("taste/get"), { userId }, read);
      return row?.json ? String(row.json) : null;
    },
    async set(userId: string, json: string): Promise<void> {
      await db.query(q("taste/set"), { userId, json });
    },
    /** Everyone on a trip, with their quiz JSON (null when they have none). */
    async members(tripId: string): Promise<{ id: string; name: string; json: string | null }[]> {
      const rows = await db.query<{ id: string; name: string; json: unknown }>(q("taste/members"), { tripId }, read);
      return rows.map((r) => ({ id: String(r.id), name: String(r.name ?? ""), json: r.json ? String(r.json) : null }));
    },
    /** Catalogue places by id, in no particular order; unknown ids are left out. */
    async places(ids: string[]): Promise<TastePlaceRow[]> {
      if (!ids.length) return [];
      const rows = await db.query<Record<string, unknown>>(q("taste/places"), { ids }, read);
      return rows.map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ""),
        category: str(r.category),
        url: str(r.url),
        lat: optNum(r.lat),
        lon: optNum(r.lon),
        wikidataQid: str(r.wikidataQid),
        cityCode: str(r.cityCode),
        cityName: str(r.cityName),
        tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
      }));
    },
    /** Well-known catalogue places of these categories, those likely to have a photo first. */
    async pairCandidates(categories: string[], maxRank: number): Promise<PairCandidate[]> {
      const rows = await db.query<Record<string, unknown>>(q("taste/pair-candidates"), { categories, maxRank }, read);
      return rows.map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ""),
        category: String(r.category),
        rank: num(r.rank),
        cityCode: String(r.cityCode),
        cityName: String(r.cityName ?? r.cityCode),
        hasQid: r.hasQid === true,
      }));
    },
  };
}

export type TasteRepository = ReturnType<typeof tasteRepository>;
