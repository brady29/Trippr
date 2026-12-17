import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";
import { optNum } from "./util";

/** What a watch is on: a flight leg, or an area's typical stay price. */
export type WatchTarget = "leg" | "area";

/** One member's watch, as stored on (:User)-[:WATCHES]->(:Leg|:Area). */
export interface StoredWatch {
  id: string;
  userId: string;
  name: string;
  thresholdPct: number;
  targetCad: number | null;
  since: string;
  baselineCad: number | null;
  lastAlertCad: number | null;
}

/** An area watch with what the stay check needs to price it and say where it is. */
export interface StoredAreaWatch extends StoredWatch {
  areaName: string;
  cityCode: string;
  tripId: string;
}

const toWatch = (r: Record<string, unknown>): StoredWatch => ({
  id: String(r.id),
  userId: String(r.userId),
  name: String(r.name ?? ""),
  thresholdPct: optNum(r.threshold) ?? 15,
  targetCad: optNum(r.targetCad),
  since: String(r.since ?? ""),
  baselineCad: optNum(r.baselineCad),
  lastAlertCad: optNum(r.lastAlertCad),
});

/** Price watches (spec feature 12). */
export function watchesRepository(db: GraphClient) {
  const q = (name: string) => cypher(`watches/${name}`, db.dialect);
  const read = { readOnly: true };
  return {
    /** Start or change a watch; returns when it started. A change keeps the start time and starting price. */
    async set(target: WatchTarget, id: string, userId: string, w: { thresholdPct: number; targetCad: number | null; baselineCad: number | null }): Promise<string | null> {
      const [row] = await db.query<{ since: unknown }>(q(`${target}-set`), {
        id,
        userId,
        threshold: w.thresholdPct,
        targetCad: w.targetCad,
        baselineCad: w.baselineCad,
        now: nowIso(),
      });
      return row ? String(row.since) : null;
    },

    async remove(target: WatchTarget, id: string, userId: string): Promise<void> {
      await db.query(q(`${target}-delete`), { id, userId });
    },

    /** Everyone watching one leg or area, earliest first. */
    async list(target: WatchTarget, id: string): Promise<StoredWatch[]> {
      const rows = await db.query<Record<string, unknown>>(q(`${target}-list`), { id }, read);
      return rows.map((r) => toWatch({ ...r, id }));
    },

    /** The watches on these legs (the snapshot job). */
    async forLegs(legIds: string[]): Promise<StoredWatch[]> {
      if (!legIds.length) return [];
      const rows = await db.query<Record<string, unknown>>(q("legs-many"), { ids: legIds }, read);
      return rows.map(toWatch);
    },

    /** Every area watch by a member still on the area's trip (the stay check). */
    async allAreas(): Promise<StoredAreaWatch[]> {
      const rows = await db.query<Record<string, unknown>>(q("areas-all"), {}, read);
      return rows.map((r) => ({ ...toWatch(r), areaName: String(r.areaName ?? ""), cityCode: String(r.cityCode ?? ""), tripId: String(r.tripId) }));
    },

    /** The first price known after the watch started becomes its starting price (no-op once it has one). */
    async setBaseline(target: WatchTarget, id: string, userId: string, priceCad: number): Promise<void> {
      await db.query(q(`${target}-baseline`), { id, userId, priceCad });
    },

    /** The price the last notice was about. */
    async markAlerted(target: WatchTarget, id: string, userId: string, priceCad: number): Promise<void> {
      await db.query(q(`${target}-alerted`), { id, userId, priceCad });
    },
  };
}
