import type { Config } from "../../config";
import type { Repositories } from "../../repositories";

/**
 * The seam between Gadaboo and wherever stay prices come from. There is no
 * live hotel rate provider yet (docs/hotel-prices-provider-spike.md), so the
 * default source is the area's typical price: the Inside Airbnb median a
 * night already in the stay bundle. A provider (HOTEL_PRICES_PROVIDER) slots
 * in here without touching the watch check or the routes.
 */
export interface StayPriceQuery {
  areaId: string;
  cityCode: string;
  /** The stay's dates and group size, for a provider that quotes them; the typical price ignores them. */
  checkIn?: string | null;
  checkOut?: string | null;
  guests?: number | null;
}

export interface StayPriceQuote {
  /** CAD a night. */
  priceCad: number;
  /** "typical": a median asking price, not a quote. "quote": a provider's rate for the dates. */
  kind: "typical" | "quote";
  /** The day the price is from (the Inside Airbnb snapshot, or the day the provider was asked). */
  asOf: string | null;
}

export interface StayPriceSource {
  /** "typical" for the Inside Airbnb fallback, else the provider's name. */
  readonly id: string;
  quote(query: StayPriceQuery): Promise<StayPriceQuote | null>;
}

interface StoredCard {
  price?: { medianCad?: unknown } | null;
  snapshotDate?: unknown;
}

/** The area's median asking price a night, from the stay card the bundle load stored on it. */
export function createTypicalPriceSource(repos: Pick<Repositories, "stay">): StayPriceSource {
  return {
    id: "typical",
    async quote({ areaId }) {
      const card = await repos.stay.areaCard(areaId);
      const stored = card?.stay as StoredCard | null | undefined;
      const median = stored?.price?.medianCad;
      if (typeof median !== "number" || !(median > 0)) return null;
      return { priceCad: Math.round(median), kind: "typical", asOf: typeof stored?.snapshotDate === "string" ? stored.snapshotDate : (card?.snapshotDate ?? null) };
    },
  };
}

/** The stay price source the configuration asks for. With no provider (the default), the typical price. */
export function resolveStayPriceSource(config: Pick<Config, "HOTEL_PRICES_PROVIDER">, repos: Pick<Repositories, "stay">): StayPriceSource {
  switch (config.HOTEL_PRICES_PROVIDER) {
    case "none":
    default:
      return createTypicalPriceSource(repos);
  }
}
