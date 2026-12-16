import { z } from "zod";
import type { Cover } from "./media";
import type { LibraryActivity } from "./dto";

/**
 * The map's Explore layer and each member's Saved places (docs/mindtrip-features-spec.md, feature 9).
 */

// --- Explore: catalogue places in view that are not ideas in this trip yet -------------------------------------

export const EXPLORE_LIMIT_MAX = 60;
export const EXPLORE_KM_MAX = 50;

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

/** "food,nature" or repeated ?tags=; lower case, at most 10. */
const tagList = z.preprocess(
  (v) => {
    if (v == null || v === "") return undefined;
    const parts = (Array.isArray(v) ? v : [v]).flatMap((s) => String(s).split(","));
    const tags = [...new Set(parts.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    return tags.length ? tags : undefined;
  },
  z.array(z.string().max(24)).max(10).optional(),
);

/** GET /trips/:id/explore?lat=&lon=&km=&tags=&limit= */
export const exploreQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  /** How far from the point, in km: the map's view as a circle. */
  km: z.preprocess(emptyToUndefined, z.coerce.number().positive().max(EXPLORE_KM_MAX).default(5)),
  /** Places with any of these tags (colour tags or the enrichment's categories). */
  tags: tagList,
  limit: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(EXPLORE_LIMIT_MAX).default(EXPLORE_LIMIT_MAX)),
});
export type ExploreQuery = z.input<typeof exploreQuery>;
export type ExploreParams = z.output<typeof exploreQuery>;

export interface ExploreResponse {
  /** Nearest first. Every one is a catalogue place of this trip nobody has voted on, commented on or planned. */
  places: LibraryActivity[];
  /** True when more places were in the circle than `limit`. */
  truncated: boolean;
}

// --- Saved places: one list per person, (:User)-[:SAVED]->(:Activity) ---------------------------------------------

export interface SavedPlace {
  id: string;
  title: string;
  cityCode: string;
  cityName: string;
  countryIso: string | null;
  lat: number | null;
  lon: number | null;
  tags: string[];
  cover?: Cover;
  summary: string | null;
  savedAt: string;
  /** The trips of yours this place is already in (a catalogue place can be in several). */
  tripIds: string[];
}

export interface SavedResponse {
  places: SavedPlace[];
}

/** What POST /trips/:id/saved/:activityId did: voted for a place the trip has, or copied it in as a new idea. */
export interface AddSavedResult {
  activity: LibraryActivity;
  outcome: "voted" | "copied";
}
