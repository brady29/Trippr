import { CURRENCIES } from "@gadaboo/rules";

/**
 * Exchange rates for expenses: the Bank of Canada's latest daily averages
 * (Valet API, public, no key; free to use with attribution), fetched at most
 * once a day when someone asks and kept in the graph. Without them (the bank
 * unreachable, or FX_RATES=off) the built-in rough table is used, and the
 * answer says so.
 */

export interface FxRates {
  source: "boc" | "table";
  /** The day the rates are for (the bank's last business day); null for the table. */
  date: string | null;
  /** CAD per one unit of each currency. */
  cadPer: Record<string, number>;
  attribution: string | null;
}

export const BOC_GROUP_URL = "https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?recent=1";
export const BOC_ATTRIBUTION = "Exchange rates from the Bank of Canada (bankofcanada.ca), daily average rates.";

/** The built-in table, as rates. */
export function tableRates(): FxRates {
  const cadPer = Object.fromEntries(Object.entries(CURRENCIES).flatMap(([code, c]) => (c.cad ? [[code, c.cad]] : [])));
  return { source: "table", date: null, cadPer, attribution: null };
}

/** Parse the Valet group answer: { observations: [{ d: "2026-11-27", FXUSDCAD: { v: "1.3912" }, ... }] }. */
export function parseBoc(body: unknown): { date: string; cadPer: Record<string, number> } | null {
  const obs = (body as { observations?: Record<string, unknown>[] })?.observations;
  const latest = Array.isArray(obs) ? obs.at(-1) : undefined;
  if (!latest || typeof latest.d !== "string") return null;
  const cadPer: Record<string, number> = { CAD: 1 };
  for (const [key, value] of Object.entries(latest)) {
    const m = /^FX([A-Z]{3})CAD$/.exec(key);
    const v = Number((value as { v?: string })?.v);
    if (m && Number.isFinite(v) && v > 0) cadPer[m[1]!] = v;
  }
  return Object.keys(cadPer).length > 1 ? { date: latest.d, cadPer } : null;
}

export async function fetchBoc(fetchImpl: typeof fetch = fetch): Promise<{ date: string; cadPer: Record<string, number> } | null> {
  const res = await fetchImpl(BOC_GROUP_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;
  return parseBoc(await res.json());
}

/** The bank's rates where it has them, the table's for the rest (it doesn't publish every currency the trip meets). */
export function mergeWithTable(boc: { date: string; cadPer: Record<string, number> }): FxRates {
  return { source: "boc", date: boc.date, cadPer: { ...tableRates().cadPer, ...boc.cadPer }, attribution: BOC_ATTRIBUTION };
}

/** How many `to` one `from` buys at these rates; null when either is unknown. */
export function rateBetween(rates: Pick<FxRates, "cadPer">, from: string, to: string): number | null {
  if (from === to) return 1;
  const a = rates.cadPer[from];
  const b = rates.cadPer[to];
  return a && b ? a / b : null;
}
