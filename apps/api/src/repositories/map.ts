import type { Role, SavedPlace } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { parseCover } from "./media";
import { cypher } from "./queries";
import { optNum } from "./util";

type SavedRow = {
  id: string;
  title: string;
  cityCode: string;
  cityName: string;
  countryIso: string | null;
  lat: unknown;
  lon: unknown;
  tags: string[] | null;
  cover: unknown;
  summary: string | null;
  savedAt: string;
  tripIds: string[] | null;
};

/** A box around a point, wide enough for `km` in every direction. */
export function boxAround(lat: number, lon: number, km: number) {
  const dLat = km / 111;
  const dLon = km / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return { south: lat - dLat, north: lat + dLat, west: lon - dLon, east: lon + dLon };
}

/** The map's own reads and writes (feature 9): the Explore layer and each member's Saved places. */
export function mapRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** Catalogue places of the trip in a box that nobody in the group has taken up, best ranked first. */
    async explore(tripId: string, box: ReturnType<typeof boxAround>, tags: string[] | null, cap: number) {
      const rows = await db.query<{ id: string; lat: unknown; lon: unknown }>(q("map/explore"), { tripId, ...box, tags, cap }, read);
      return rows
        .map((r) => ({ id: r.id, lat: optNum(r.lat), lon: optNum(r.lon) }))
        .filter((r): r is { id: string; lat: number; lon: number } => r.lat != null && r.lon != null);
    },

    /** The best role the member has on any trip the activity is in, or null. */
    async saveRole(activityId: string, userId: string): Promise<{ tripId: string; role: Role } | null> {
      const rows = await db.query<{ tripId: string; role: Role | null }>(q("map/save-role"), { activityId, userId }, read);
      const rank: Record<Role, number> = { owner: 3, editor: 2, viewer: 1 };
      const best = rows.filter((r) => r.role).sort((a, b) => rank[b.role!] - rank[a.role!])[0];
      return best ? { tripId: best.tripId, role: best.role! } : null;
    },

    async save(userId: string, activityId: string, now: string): Promise<string | null> {
      const [row] = await db.query<{ savedAt: string }>(q("map/save"), { userId, activityId, now });
      return row?.savedAt ?? null;
    },

    async unsave(userId: string, activityId: string) {
      await db.query(q("map/unsave"), { userId, activityId });
    },

    async saved(userId: string): Promise<SavedPlace[]> {
      const rows = await db.query<SavedRow>(q("map/saved-list"), { userId }, read);
      return rows.map((r) => {
        const cover = parseCover(r.cover);
        const lat = optNum(r.lat);
        const lon = optNum(r.lon);
        const pinned = lat != null && lon != null;
        return {
          id: r.id,
          title: r.title,
          cityCode: r.cityCode,
          cityName: r.cityName,
          countryIso: r.countryIso ?? null,
          lat: pinned ? lat : null,
          lon: pinned ? lon : null,
          tags: [...(r.tags ?? [])],
          ...(cover ? { cover } : {}),
          summary: r.summary?.trim() ? r.summary : null,
          savedAt: String(r.savedAt),
          tripIds: [...(r.tripIds ?? [])],
        };
      });
    },

    async inTrip(activityId: string, tripId: string): Promise<boolean> {
      return (await db.query(q("map/in-trip"), { activityId, tripId }, read)).length > 0;
    },

    /** Copy a place into another trip as a new idea (same city, pin, links and tags). */
    async copy(sourceId: string, tripId: string, id: string, userId: string, now: string) {
      await db.query(q("map/copy"), { sourceId, tripId, id, userId, now });
    },
  };
}

export type MapRepository = ReturnType<typeof mapRepository>;
