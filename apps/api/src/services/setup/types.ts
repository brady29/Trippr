import type { PlannerKind, TripSetupAnswers } from "@gadaboo/contracts";
import type { BudgetStyle, MustDo } from "@gadaboo/rules";
import { z } from "zod";

/** The quiz answers as saved on the trip: the quiz, plus the must-dos from the first step. */
export type SavedAnswers = TripSetupAnswers & { mustDos?: MustDo[] };

export interface HomePlace {
  code: string;
  name: string;
  countryIso: string;
  lat: number;
  lon: number;
}

/** Everything a planner knows about the trip before it starts. */
export interface PlannerInput {
  tripName: string;
  startDate: string;
  latestReturn: string | null;
  /** Nights between the start and the home-by date; null when there is no home-by date. */
  totalNights: number | null;
  travellers: number;
  /** The home city as typed, and where it is when it was picked from the list. */
  homeName: string | null;
  home: HomePlace | null;
  answers: SavedAnswers;
  /** Must-dos with their city names. */
  mustDos: (MustDo & { cityName: string })[];
  style: BudgetStyle;
  budgetPerPerson: number | null;
  /** Who's going, from the members' taste quizzes (spec feature 6): persona, pace, interests and diet. Never allergies. */
  group?: GroupMember[];
}

/** One member of the group as the planner sees them. */
export interface GroupMember {
  name: string;
  persona: string | null;
  pace: string | null;
  interests: string[];
  diet: string[];
}

/** The planner's answer, before the dates are worked out and anything is written. */
export const planSchema = z.object({
  /** Two to four sentences to the group about the plan. */
  summary: z.string().max(1200),
  /** Cities in the order to visit them, with the nights each deserves. Must-do cities may be included. */
  cities: z
    .array(
      z.object({
        cityCode: z.string().regex(/^[A-Z]{3}$/),
        nights: z.number().int().min(1).max(21).nullish(),
        why: z.string().max(300).nullish(),
      }),
    )
    .max(14),
  /** Neighbourhoods to stay in. */
  stays: z
    .array(
      z.object({
        cityCode: z.string().regex(/^[A-Z]{3}$/),
        name: z.string().min(1).max(80),
        why: z.string().max(300),
        vibes: z.array(z.string().max(24)).max(4).default([]),
        lat: z.number().min(-90).max(90).nullish(),
        lon: z.number().min(-180).max(180).nullish(),
      }),
    )
    .max(30),
  /** Things to do, for the group to swipe on. */
  ideas: z
    .array(
      z.object({
        cityCode: z.string().regex(/^[A-Z]{3}$/),
        title: z.string().min(1).max(120),
        tags: z.array(z.string().max(24)).max(4).default([]),
        why: z.string().max(300).nullish(),
        /** The place on Google Maps, from Maps grounding (filled in by Gadaboo, never by the model). */
        mapsUrl: z.string().nullish(),
      }),
    )
    .max(60),
  /** Short practical tips (visas, passes, seasons). */
  tips: z.array(z.string().max(300)).max(8).default([]),
});
export type Plan = z.infer<typeof planSchema>;

export interface PlannerProgress {
  /** A short line about what the planner is doing now ("Comparing Kyoto and Osaka"). */
  (detail: string): void;
}

export interface Planner {
  kind: PlannerKind;
  model: string | null;
  plan(input: PlannerInput, tools: PlannerTools, progress: PlannerProgress, signal: AbortSignal): Promise<Plan>;
}

export interface PlaceSummary {
  code: string;
  name: string;
  countryIso: string;
  countryName: string;
  lat: number;
  lon: number;
  population: number | null;
}

export interface CityDetails extends PlaceSummary {
  /** How much Gadaboo knows: ideas trips have there. */
  ideas: number;
  /** One person's day at the group's comfort level, CAD (stay, food, activities, getting around). */
  dailyPerPersonCad: number;
  /** Neighbourhoods Gadaboo already suggests there. */
  knownAreas: { name: string; vibes: string[] }[];
  airport: boolean;
  rail: boolean;
}

export interface TravelBetween {
  from: string;
  to: string;
  km: number;
  /** Ways to go, best first: mode, door-to-door hours and one-way cost per person (flights in the group's cabin). */
  options: { mode: string; hours: number; perPersonCad: number }[];
}

/** What a planner can look up. Both planners use the same tools, so the rules planner sees what Gemini sees. */
export interface PlannerTools {
  searchPlaces(query: string): Promise<PlaceSummary[]>;
  citiesInCountry(countryIso: string, limit?: number): Promise<(PlaceSummary & { ideas: number })[]>;
  cityDetails(codes: string[]): Promise<CityDetails[]>;
  /** `from` may be "HOME" for the group's home city. */
  travel(from: string, to: string): Promise<TravelBetween | null>;
}
