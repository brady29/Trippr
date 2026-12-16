import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum } from "./util";

export interface NearbyPin {
  id: string;
  lat: number;
  lon: number;
}

const KM_PER_DEGREE = 111.32;

/** Places near a point, for "Near you now". Reads only: the point is never stored. */
export function nearbyRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** Pinned places of the trip within `km` (as a box; the caller measures the real distance), closest first. */
    async pins(tripId: string, point: { lat: number; lon: number }, km: number, cap: number): Promise<NearbyPin[]> {
      const dLat = km / KM_PER_DEGREE;
      const cos = Math.max(0.01, Math.cos((point.lat * Math.PI) / 180));
      const dLon = km / (KM_PER_DEGREE * cos);
      const rows = await db.query<{ id: string; lat: unknown; lon: unknown }>(
        q("nearby/candidates"),
        {
          tripId,
          lat: point.lat,
          lon: point.lon,
          south: point.lat - dLat,
          north: point.lat + dLat,
          west: point.lon - dLon,
          east: point.lon + dLon,
          lonScale: cos * cos,
          cap,
        },
        read,
      );
      return rows.flatMap((r) => {
        const lat = optNum(r.lat);
        const lon = optNum(r.lon);
        return lat == null || lon == null ? [] : [{ id: String(r.id), lat, lon }];
      });
    },

    /** Categories this member voted up in the trip. */
    async likedCategories(tripId: string, userId: string): Promise<Set<string>> {
      const rows = await db.query<{ category: string; n: unknown }>(q("nearby/liked-categories"), { tripId, userId }, read);
      return new Set(rows.filter((r) => num(r.n) > 0).map((r) => String(r.category)));
    },
  };
}
