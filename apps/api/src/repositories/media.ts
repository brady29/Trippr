import type { MediaCoverage, MediaItem } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { optNum } from "./util";

export interface MediaPlace {
  id: string;
  title: string;
  url: string | null;
  lat: number | null;
  lon: number | null;
  wikidataQid: string | null;
  category: string | null;
  cityName?: string | null;
}

export interface CachedMedia {
  items: MediaItem[];
  fetchedAt: string;
  key: string;
  ttlDays: number;
}

/** Swipe card media: (:MediaCache {id: activityId, items (JSON), fetchedAt, key, ttlDays}). */
export function mediaRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async places(tripId: string, ids: string[]): Promise<MediaPlace[]> {
      const rows = await db.query<Record<string, unknown>>(q("media/places"), { tripId, ids }, read);
      return rows.map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ""),
        url: r.url ? String(r.url) : null,
        cityName: r.cityName ? String(r.cityName) : null,
        lat: optNum(r.lat),
        lon: optNum(r.lon),
        wikidataQid: r.wikidataQid ? String(r.wikidataQid) : null,
        category: r.category ? String(r.category) : null,
      }));
    },
    async cached(ids: string[]): Promise<Map<string, CachedMedia>> {
      const rows = await db.query<{ id: string; items: string; fetchedAt: string; key: string; ttlDays: number }>(q("media/cache-get"), { ids }, read);
      const out = new Map<string, CachedMedia>();
      for (const r of rows) {
        try {
          out.set(String(r.id), { items: JSON.parse(r.items) as MediaItem[], fetchedAt: String(r.fetchedAt), key: String(r.key), ttlDays: Number(r.ttlDays) || 7 });
        } catch {
          // A broken entry is looked up again.
        }
      }
      return out;
    },
    async coverage(): Promise<MediaCoverage> {
      const [r] = await db.query<Record<keyof MediaCoverage, unknown>>(q("media/coverage"), {}, read);
      const n = (v: unknown) => optNum(v) ?? 0;
      return { lookedUp: n(r?.lookedUp), withMedia: n(r?.withMedia), withPhoto: n(r?.withPhoto), withClip: n(r?.withClip), withFlickr: n(r?.withFlickr) };
    },
    async save(id: string, items: MediaItem[], key: string, ttlDays: number, now: string): Promise<void> {
      await db.query(q("media/cache-set"), { id, items: JSON.stringify(items), key, ttlDays, now });
    },
  };
}
