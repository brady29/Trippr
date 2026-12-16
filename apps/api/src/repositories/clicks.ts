import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num } from "./util";

/**
 * Booking link clicks through GET /go/:linkId: one (:BookingClick) counter per UTC day, site, kind and trip. Nothing
 * about who clicked is stored.
 */
export function clicksRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    async record(click: { day: string; site: string; kind: string; tripId: string | null }): Promise<{ count: number; tripId: string | null }> {
      const [row] = await db.query<{ count: number; tripId: string | null }>(q("clicks/record"), { ...click, tripId: click.tripId ?? "" });
      return { count: num(row?.count ?? 0), tripId: row?.tripId ?? null };
    },
  };
}
