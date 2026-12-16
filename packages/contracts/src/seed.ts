import { z } from "zod";
import type { City } from "./dto";
import { cityCode } from "./schemas";

/**
 * Start a trip from a link or a screenshot (docs/mindtrip-features-spec.md, feature 5). `POST /seed` reads a link,
 * some text or one file (a photo or a PDF) and answers with what a new trip could start from: cities, a country, a
 * length, a title and the places it names. The web then opens the new-trip wizard with those filled in, and after
 * setup the places become ideas on the trip (`POST /trips/:id/seed`).
 */

/** Places a seed turns into ideas straight away; the rest of a long list waits in the trip's inbox for a person. */
export const SEED_MAX_PLACES = 10;
/** Places past the first SEED_MAX_PLACES that are kept for the inbox; anything beyond is dropped. */
export const SEED_MAX_MORE = 20;
/** Cities a seed can suggest. */
export const SEED_MAX_CITIES = 6;
/** The longest trip a seed suggests, in days. */
export const SEED_MAX_DAYS = 60;

/** One place a post or screenshot names: a restaurant, a view, a museum. */
export const seedPlaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** A Gadaboo city code, when the place's city is known. */
  cityCode: cityCode.nullable(),
  /** The city as the post named it, for showing when there's no code. */
  cityName: z.string().trim().max(80).nullable(),
  /** Where it came from: the post itself, or the place's own page. */
  url: z.string().trim().url().max(2000).nullable(),
  /** One line on why it's worth going. */
  note: z.string().trim().max(280).nullable(),
  tags: z.array(z.string().trim().toLowerCase().min(1).max(24)).max(3),
});
export type SeedPlace = z.infer<typeof seedPlaceSchema>;

/** POST /seed as JSON: a link, some text, or both. (A file goes as multipart with an optional `text` field.) */
export const seedBody = z
  .object({
    url: z.string().trim().url().max(2000).optional(),
    text: z.string().trim().max(4000).optional(),
  })
  .refine((b) => Boolean(b.url || b.text), { message: "Paste a link or some text first" });
export type SeedBody = z.infer<typeof seedBody>;

/** What POST /seed found. Places are capped at SEED_MAX_PLACES; `more` holds the rest of a long list. */
export interface SeedResult {
  /** A name for the trip, like "Chengdu food trip"; null when nothing suggests one. */
  title: string | null;
  /** The country the post is about, when there is one. */
  country: { iso: string; name: string } | null;
  /** Cities Gadaboo knows, in the order the post goes through them. */
  cities: City[];
  /** How long the post suggests staying, in days. */
  suggestedDays: number | null;
  /** A short summary for the planner: what the post is about, the season, the kind of trip. */
  notes: string | null;
  places: SeedPlace[];
  /** Places past the first SEED_MAX_PLACES: they wait in the trip's inbox for someone to add them. */
  more: SeedPlace[];
  /** The link it read, if any. */
  url: string | null;
  /** Said to the person when the seed found nothing to start from, e.g. "send a screenshot instead". */
  message: string | null;
}

/** The same shape, checked (unit tests, and the web reading a saved seed back). */
export const seedResultSchema = z.object({
  title: z.string().max(80).nullable(),
  country: z.object({ iso: z.string().length(2), name: z.string() }).nullable(),
  cities: z.array(z.object({ code: cityCode, name: z.string() }).passthrough()).max(SEED_MAX_CITIES),
  suggestedDays: z.number().int().min(1).max(SEED_MAX_DAYS).nullable(),
  notes: z.string().max(500).nullable(),
  places: z.array(seedPlaceSchema).max(SEED_MAX_PLACES),
  more: z.array(seedPlaceSchema).max(SEED_MAX_MORE),
  url: z.string().nullable(),
  message: z.string().nullable(),
});

/** POST /trips/:id/seed: the places from a seed, to become ideas on the trip (the rest wait in its inbox). */
export const seedIdeasBody = z.object({
  places: z.array(seedPlaceSchema).max(SEED_MAX_PLACES),
  more: z.array(seedPlaceSchema).max(SEED_MAX_MORE).default([]),
  /** The link the seed read, kept on each idea that has no link of its own. */
  url: z.string().trim().url().max(2000).nullish(),
});
export type SeedIdeasBody = z.input<typeof seedIdeasBody>;

/** What POST /trips/:id/seed did. */
export interface SeedIdeasResult {
  /** Ideas added to the trip. */
  added: number;
  /** Places waiting in the inbox for a person (the rest of a long list, or a city Gadaboo couldn't tell). */
  waiting: number;
}
