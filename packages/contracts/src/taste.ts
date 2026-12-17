import { DIETS, EATING, INTERESTS, MAX_TASTE_TAGS, PACES, SPEND_AREAS, TONES, type AdventurousEating, type Diet, type DietFlag, type Interest, type SpendArea, type Tone, type TripPace } from "@gadaboo/rules";
import { z } from "zod";
import type { MediaItem } from "./media";

/**
 * Each person's taste quiz (spec feature 6). The answers belong to the person and follow them to every trip, stored
 * as User.tasteJson. Other members see a person's persona line and interests, never their food notes; allergies go
 * to the agent only.
 */

const enumOf = <T extends string>(values: readonly T[]) => z.enum(values as unknown as [T, ...T[]]);
const placeId = z.string().min(1).max(64);
const spend = z.array(enumOf(SPEND_AREAS)).max(SPEND_AREAS.length);

/** PUT /me/taste: the whole quiz, every answer optional. `skipped` records "not now" so the quiz isn't offered again. */
export const tasteBody = z.object({
  pace: enumOf(PACES).nullable().default(null),
  tags: z.array(enumOf(INTERESTS)).max(MAX_TASTE_TAGS).default([]),
  /** Catalogue places picked in "this or that". */
  likes: z.array(placeId).max(12).default([]),
  /** The places they were up against. */
  dislikes: z.array(placeId).max(12).default([]),
  diet: z.array(enumOf(DIETS)).max(DIETS.length).default([]),
  allergies: z.string().trim().max(200).default(""),
  adventurousEating: enumOf(EATING).nullable().default(null),
  splurge: spend.default([]),
  save: spend.default([]),
  tone: enumOf(TONES).nullable().default(null),
  /** The person's own persona line; empty or null lets Gadaboo write one. */
  persona: z.string().trim().max(120).nullable().default(null),
  skipped: z.boolean().default(false),
});
export type TasteInput = z.input<typeof tasteBody>;

export interface Taste {
  pace: TripPace | null;
  tags: Interest[];
  likes: string[];
  dislikes: string[];
  diet: Diet[];
  allergies: string;
  adventurousEating: AdventurousEating | null;
  splurge: SpendArea[];
  save: SpendArea[];
  tone: Tone | null;
  /** "Night-market hunter who'd rather walk than queue." */
  persona: string | null;
  /** Who wrote the persona: Gadaboo (Gemini, or the plain fallback) or the person. */
  personaBy: "gadaboo" | "you" | null;
  /** They pressed "Not now": nothing else is set. */
  skipped: boolean;
  updatedAt: string;
}

/** GET and PUT /me/taste. `asked` is false until the quiz was answered or skipped once. */
export interface TasteView {
  asked: boolean;
  taste: Taste | null;
}

/** One side of a "this or that" pair. */
export interface TastePlace {
  id: string;
  title: string;
  cityName: string;
  category: string | null;
  /** The first photo the media lookup found, when there is one. */
  photo: MediaItem | null;
}

export interface TastePair {
  /** "A temple or a night market". */
  question: string;
  a: TastePlace;
  b: TastePlace;
}

/** GET /me/taste/pairs: up to six pairs of catalogue places, chosen to split taste. Empty without a catalogue. */
export interface TastePairs {
  pairs: TastePair[];
}

/** What other members see of someone's taste (GET /trips/:id/tastes). Never diet, allergies or likes. */
export interface MemberTaste {
  id: string;
  name: string;
  persona: string | null;
  tags: Interest[];
  pace: TripPace | null;
}

export type { DietFlag };
