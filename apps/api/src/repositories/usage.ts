import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

/** One AI usage counter for one UTC day. */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Estimated cost in millionths of a US dollar. */
  costMicros: number;
}

export const NO_USAGE: UsageTotals = { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 };

const totals = (row: Partial<Record<keyof UsageTotals, unknown>> | undefined): UsageTotals => ({
  calls: Number(row?.calls ?? 0),
  inputTokens: Number(row?.inputTokens ?? 0),
  outputTokens: Number(row?.outputTokens ?? 0),
  costMicros: Number(row?.costMicros ?? 0),
});

/** (:Usage {id: "<key>|<day>", key, day, calls, inputTokens, outputTokens, costMicros}): the AI budget's counters in the graph. */
export function usageRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const id = (key: string, day: string) => `${key}|${day}`;
  return {
    async add(key: string, day: string, delta: Partial<UsageTotals>): Promise<UsageTotals> {
      const [row] = await db.query<UsageTotals>(q("usage/add"), {
        id: id(key, day),
        key,
        day,
        calls: Math.round(delta.calls ?? 0),
        inputTokens: Math.round(delta.inputTokens ?? 0),
        outputTokens: Math.round(delta.outputTokens ?? 0),
        costMicros: Math.round(delta.costMicros ?? 0),
      });
      return totals(row);
    },
    async get(key: string, day: string): Promise<UsageTotals> {
      const [row] = await db.query<UsageTotals>(q("usage/get"), { id: id(key, day) }, { readOnly: true });
      return totals(row);
    },
    async prune(before: string): Promise<void> {
      await db.query(q("usage/prune"), { before });
    },
  };
}
