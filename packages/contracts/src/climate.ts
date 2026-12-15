import type { ClimateMonth } from "@gadaboo/rules";
import { z } from "zod";

/** What each month is usually like in the cities asked for. A city not looked up yet (or unknown) is left out. */
export interface ClimateResponse {
  /** By city code: twelve months, January first. */
  items: Record<string, ClimateMonth[]>;
  /** Where the figures come from, to show next to them. */
  source: string;
  /**
   * Cities that exist but whose figures are still being looked up: ask for these again in a moment. Empty when the
   * answer is complete; missing only from an API older than this field.
   */
  pending?: string[];
}

export const climateQuery = z.object({
  cities: z
    .string()
    .transform((s) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(z.string().min(1).max(40)).min(1).max(40)),
});
