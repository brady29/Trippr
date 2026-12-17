import { z } from "zod";

/**
 * Price watches (spec feature 12). A member watches a flight leg, or the
 * typical price of an area to stay, and gets a price_drop notice when the
 * price falls far enough below where it was when they started, or under
 * their target. Stored as (:User)-[:WATCHES {threshold, targetCad, since,
 * baselineCad}]->(:Leg) or ->(:Area).
 */

/** PUT /legs/:id/watch and PUT /areas/:id/watch. Both optional: the threshold defaults to the server's drop percent. */
export const watchBody = z
  .object({
    /** Percent below the starting price worth a notice. */
    thresholdPct: z.number().int().min(1).max(90).optional(),
    /** A price per person (flights) or a night (stays), in CAD, at or under which to hear about it. Null clears it. */
    targetCad: z.number().positive().max(100_000).nullish(),
  })
  .strict();
export type WatchBody = z.infer<typeof watchBody>;

export interface PriceWatchView {
  thresholdPct: number;
  targetCad: number | null;
  /** When the watch started (ISO time). */
  since: string;
  /** The price when the watch started; null when there was none yet (the next price becomes it). */
  baselineCad: number | null;
}

export interface WatcherView {
  userId: string;
  name: string;
  mine: boolean;
}

/** GET, PUT and DELETE /legs/:id/watch and /areas/:id/watch. */
export interface WatchState {
  /** "flight" for a leg, "stay" for an area's typical price. */
  kind: "flight" | "stay";
  /** The leg or area id. */
  id: string;
  /** The threshold a new watch gets unless one is given. */
  defaultThresholdPct: number;
  /** The price a watch is measured against now (per person for flights, a night for stays); null when none is known yet. */
  priceCad: number | null;
  /**
   * What the price is. "estimate": a flight snapshot from recent searches. "typical": the area's median asking
   * price from Inside Airbnb, not a quote. "quote": a hotel rate from a provider.
   */
  priceKind: "estimate" | "typical" | "quote" | null;
  /** The viewer's own watch, if they have one. */
  mine: PriceWatchView | null;
  /** Everyone on the trip watching it. */
  watchers: WatcherView[];
  /** False when this can't be watched (not a flight between airports, or flight prices are off). */
  watchable: boolean;
}

/** Labels for the stay fallback, so the web and the notice say the same thing. */
export const TYPICAL_PRICE_LABEL = "typical price";
export const TYPICAL_PRICE_NOTE = "The typical price is the median asking price a night from Inside Airbnb, refreshed when the stay data is. It is not a quote.";
