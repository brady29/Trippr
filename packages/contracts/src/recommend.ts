import { z } from "zod";
import { BEST_TIMES } from "./catalogue";
import type { LibraryActivity } from "./dto";

/**
 * "Suggested for this stop" (docs/data-platform-spec.md, Feature 4, Recommendations): the request and response of
 * GET /stops/:id/suggestions. The suggestions come from the group's own votes, plans and comments and the stored
 * place vectors; nothing on the request path calls an embedder or a language model.
 */

export const SUGGESTIONS_LIMIT_MAX = 20;
export const SUGGESTIONS_LIMIT_DEFAULT = 6;

const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

/** GET /stops/:id/suggestions?limit=&bestTime=&indoor= (all optional). */
export const suggestionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(SUGGESTIONS_LIMIT_MAX).default(SUGGESTIONS_LIMIT_DEFAULT),
  /** Enrichment: only places best at this time of day (places good at any time always match). */
  bestTime: optional(z.enum(BEST_TIMES)),
  /** Enrichment: true = indoor places, false = outdoor places; places the enrichment could not tell are left out. */
  indoor: z.preprocess((v) => (v === true || v === "true" || v === "1" ? true : v === false || v === "false" || v === "0" ? false : undefined), z.boolean().optional()),
});
export type SuggestionsParams = z.output<typeof suggestionsQuery>;

/**
 * What the suggestions rest on:
 *  - group_taste: the group's liked places in this city (votes up, plans, comments) and their vectors;
 *  - tag_preferences: nothing liked in this city yet, so the city's own ranking leaning toward the tags the group liked elsewhere;
 *  - catalogue_rank: no signals at all (or no vectors are loaded), so the city's ranking alone.
 */
export type SuggestionBasis = "group_taste" | "tag_preferences" | "catalogue_rank";

/** A coarse word for how close two places are in meaning, never a number (the databases' scores differ a little). */
export type Closeness = "very close" | "close" | "loosely related";

/** The liked place a suggestion is similar to, with what the group did with it. */
export interface SuggestionAnchor {
  activityId: string;
  title: string;
  /** Members who voted it up. */
  voters: number;
  planned: boolean;
  /** The caller is one of the voters. */
  votedByYou: boolean;
}

export interface Suggestion {
  activity: LibraryActivity;
  /**
   * One sentence built from the inputs above (a liked place, a category and rank, a tag the group likes): written by
   * this program's rules, not by a language model.
   */
  reason: string;
  /** Why it is in the list in one word each: "similar" (to a liked place), "tag" (a tag the group likes), "rank" (the city's ranking). */
  because: "similar" | "tag" | "rank";
  anchor: SuggestionAnchor | null;
  closeness: Closeness | null;
}

export type SuggestionNoticeCode =
  /** Nothing liked in this city yet. */
  | "cold_start"
  /** No place vectors are loaded (or they could not be read), so similarity was not used. */
  | "no_vectors"
  /** The group liked places here, but none of them has a place vector, so similarity could not be used. */
  | "no_taste"
  /** Everything in the city's catalogue is already planned, voted on or filtered out. */
  | "none_left";

export interface SuggestionNotice {
  code: SuggestionNoticeCode;
  message: string;
}

/** What ordered a list: the learned preference model, or the hand-tuned rules. */
export type Ranker = "model" | "rules";

/** The learned model behind a list, in counts only. */
export interface ModelSummary {
  /** False while the trip has too few yes and no opinions: the starting weights are used as they are. */
  fitted: boolean;
  /** Opinions (votes, a must do counting as a yes) it was fitted on, and the members who gave them. */
  examples: number;
  members: number;
}

export interface SuggestionsResponse {
  stopId: string;
  cityCode: string;
  cityName: string;
  basis: SuggestionBasis;
  notice: SuggestionNotice | null;
  /** Counts only: places the group liked or disliked in this city, and members who voted. */
  signals: { liked: number; disliked: number; members: number };
  /** The tags the group likes most (colour tags like "culture"), when they shaped the list. */
  likedTags: string[];
  suggestions: Suggestion[];
  /** What ordered the suggestions (the reasons are written by the same rules either way). */
  ranker: Ranker;
  /** The learned model, when it ordered them. */
  model: ModelSummary | null;
}

/** What a client sends. */
export interface SuggestionsRequest {
  limit?: number;
  bestTime?: string;
  indoor?: boolean;
}

/** Recommendations with real groups: of the suggestions members were shown, how many they went on to like or plan. */
export interface OnlineRecommendationMetrics {
  since: string;
  shown: number;
  /** Voted up after being shown, or planned at the stop. */
  taken: number;
  /** Voted down after being shown. */
  turnedDown: number;
  takenRate: number | null;
  /** Enough suggestions shown to read anything into the rates (30 or more). */
  enough: boolean;
  byReason: { because: string; shown: number; taken: number; turnedDown: number; takenRate: number | null }[];
  /** Position 6 stands for 6 and below. */
  byPosition: { position: number; shown: number; taken: number; turnedDown: number; takenRate: number | null }[];
  /** The same counts by what ordered the list ("rules" for everything shown before the learned ranking). */
  byRanker: { ranker: string; shown: number; taken: number; turnedDown: number; takenRate: number | null }[];
  swipes: SwipeMetrics;
}

// --- the swipe deck ----------------------------------------------------------------------------------

export const DECK_LIMIT_MAX = 100;
export const DECK_LIMIT_DEFAULT = 40;

/** GET /trips/:id/deck?city=&limit= : the next cards for the member asking, best first. */
export const deckQuery = z.object({
  city: optional(z.string().min(1).max(16)),
  limit: z.coerce.number().int().min(1).max(DECK_LIMIT_MAX).default(DECK_LIMIT_DEFAULT),
});
export type DeckParams = z.output<typeof deckQuery>;

/**
 * Why a card is where it is: "model" (the member's likeliest yes first), "explore" (a kind of place the member has said
 * little about, so the model learns it too) or "rules" (net votes, own ideas, catalogue score: the order the deck had).
 */
export type DeckSource = "model" | "explore" | "rules";

export interface DeckCard {
  activity: LibraryActivity;
  /** 1 = first in this deck. */
  position: number;
  source: DeckSource;
  /** The model's chance this member says yes, 0..1 (sent back with the swipe; not for display). Null for the rules. */
  score: number | null;
}

export interface DeckResponse {
  ranker: Ranker;
  model: ModelSummary | null;
  cards: DeckCard[];
}

export const SWIPE_DIRS = ["yes", "no", "must", "skip"] as const;
export type SwipeDir = (typeof SWIPE_DIRS)[number];

/** PUT /activities/:id/swipe : what a member did with a card, and where it was in their deck. The vote is set separately. */
export const swipeBody = z.object({
  dir: z.enum(SWIPE_DIRS),
  position: z.number().int().min(1).max(10_000).nullable().optional(),
  source: z.enum(["model", "explore", "rules"]).nullable().optional(),
  ranker: z.enum(["model", "rules"]).nullable().optional(),
  score: z.number().min(0).max(1).nullable().optional(),
});
export type SwipeBody = z.output<typeof swipeBody>;

/** How swipes go: of the cards members swiped, how many they said yes to, by ranker, by why the card was there and by position. */
export interface SwipeMetrics {
  since: string;
  swipes: number;
  /** Yes and must do. */
  yes: number;
  no: number;
  skip: number;
  /** Yes and must do over yes, must do and no (skips left out). */
  yesRate: number | null;
  /** 30 or more yes-or-no swipes. */
  enough: boolean;
  byRanker: SwipeGroup[];
  bySource: SwipeGroup[];
  /** Buckets "1-5", "6-10", "11-20", "21+". */
  byPosition: SwipeGroup[];
}

export interface SwipeGroup {
  key: string;
  swipes: number;
  yes: number;
  no: number;
  skip: number;
  yesRate: number | null;
}
