import type { Repositories } from "../../repositories";
import { fetchBoc, mergeWithTable, tableRates, type FxRates } from "./rates";

const DAY = 24 * 60 * 60 * 1000;
const MEMO = 60 * 60 * 1000;

/**
 * The rates expenses default to. Fetched from the Bank of Canada at most once a
 * day (when someone asks), kept in the graph so every instance shares them,
 * and remembered in this process for an hour. Without a `fetch` the built-in
 * table is used and nothing is fetched.
 */
export function createFx(deps: { repos: Repositories; fetch: typeof fetch | null; now?: () => number; log?: { warn(obj: unknown, msg?: string): void } }) {
  const now = deps.now ?? Date.now;
  let memo: { rates: FxRates; at: number } | null = null;

  async function current(): Promise<FxRates> {
    const fetchImpl = deps.fetch;
    if (!fetchImpl) return tableRates();
    if (memo && now() - memo.at < MEMO) return memo.rates;
    const stored = await deps.repos.fx.get().catch(() => null);
    if (stored && now() - Date.parse(stored.fetchedAt) < DAY) {
      memo = { rates: mergeWithTable(stored), at: now() };
      return memo.rates;
    }
    try {
      const fresh = await fetchBoc(fetchImpl);
      if (fresh) {
        await deps.repos.fx.set(fresh.date, fresh.cadPer, new Date(now()).toISOString()).catch(() => {});
        memo = { rates: mergeWithTable(fresh), at: now() };
        return memo.rates;
      }
    } catch (error) {
      deps.log?.warn({ err: String(error) }, "exchange rates: the Bank of Canada couldn't be reached");
    }
    // Yesterday's rates beat the rough table.
    const rates = stored ? mergeWithTable(stored) : tableRates();
    memo = { rates, at: now() };
    return rates;
  }

  return { current };
}

export type Fx = ReturnType<typeof createFx>;
