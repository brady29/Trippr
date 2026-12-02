import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

/** The Bank of Canada rates last fetched: one (:FxRates {id: "boc"}) node, the rates as JSON (CAD per unit). */
export function fxRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  return {
    async get(): Promise<{ date: string; cadPer: Record<string, number>; fetchedAt: string } | null> {
      const [row] = await db.query<{ date: string; cadPer: string; fetchedAt: string }>(q("fx/get"), {}, { readOnly: true });
      if (!row?.cadPer) return null;
      try {
        return { date: String(row.date), cadPer: JSON.parse(row.cadPer) as Record<string, number>, fetchedAt: String(row.fetchedAt) };
      } catch {
        return null;
      }
    },
    async set(date: string, cadPer: Record<string, number>, fetchedAt: string): Promise<void> {
      await db.query(q("fx/set"), { date, cadPer: JSON.stringify(cadPer), fetchedAt });
    },
  };
}
