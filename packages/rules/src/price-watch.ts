/**
 * Price watches (spec feature 12): a member watches a flight or a stay's
 * typical price and hears about it when the price falls far enough below
 * where it was when they started watching, or under a target they set.
 */

/** What one member asked for when they started watching. */
export interface PriceWatchRule {
  /** Percent below the starting price that is worth a notice. */
  thresholdPct: number;
  /** A price (CAD) at or under which to hear about it, whatever the percent. */
  targetCad?: number | null;
  /** The price when the watch started (CAD); null until the first price is known. */
  baselineCad?: number | null;
  /** The price the last notice was about, so the same low isn't sent again. */
  lastAlertCad?: number | null;
}

export interface WatchAlert {
  /** "target": at or under the member's target. "drop": far enough under the starting price. */
  reason: "target" | "drop";
  priceCad: number;
  /** How far under the starting price, in CAD (0 when it isn't under). */
  downCad: number;
  /** How far under the starting price, in percent (0 when it isn't under). */
  downPct: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Whether a new price is worth a notice for this watch. Never for a price no
 * lower than the one the last notice was about, so a price that stays low is
 * told once, and again only when it falls further.
 */
export function watchAlert(watch: PriceWatchRule, priceCad: number | null | undefined): WatchAlert | null {
  if (priceCad == null || !(priceCad > 0)) return null;
  if (watch.lastAlertCad != null && priceCad >= watch.lastAlertCad) return null;
  const base = watch.baselineCad != null && watch.baselineCad > 0 ? watch.baselineCad : null;
  const downCad = base != null && priceCad < base ? Math.round(base - priceCad) : 0;
  const downPct = base != null && priceCad < base ? round1(((base - priceCad) / base) * 100) : 0;
  if (watch.targetCad != null && watch.targetCad > 0 && priceCad <= watch.targetCad) return { reason: "target", priceCad, downCad, downPct };
  if (base != null && downPct >= watch.thresholdPct) return { reason: "drop", priceCad, downCad, downPct };
  return null;
}

const money = (n: number) => `$${Math.round(n).toLocaleString("en-CA")}`;

/**
 * The notice's sentence: "Chengdu to Xi'an is $142, down $38 since you started
 * watching. Book or keep waiting." A stay says "a night" after the price.
 */
export function watchAlertText(what: string, alert: WatchAlert, options: { targetCad?: number | null; unit?: string } = {}): string {
  const price = `${money(alert.priceCad)}${options.unit ? ` ${options.unit}` : ""}`;
  const why =
    alert.downCad > 0
      ? `, down ${money(alert.downCad)} since you started watching`
      : alert.reason === "target" && options.targetCad != null
        ? `, at or under your target of ${money(options.targetCad)}`
        : "";
  return `${what} is ${price}${why}. Book or keep waiting.`;
}
