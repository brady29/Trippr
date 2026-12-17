import type { PlannerKind, TripSetupAnswers } from "@gadaboo/contracts";
import type { BudgetStyle, MustDo } from "@gadaboo/rules";
import { z } from "zod/v4";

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

const cityCode = z.string().regex(/^[A-Z]{3}$/);

/** A city in the plan, with the nights it deserves. */
const plannedCity = z.object({
  cityCode,
  nights: z.number().int().min(1).max(21).nullish(),
  why: z.string().max(300).nullish(),
});

/** A neighbourhood to stay in. */
const plannedStay = z.object({
  cityCode,
  name: z.string().min(1).max(80),
  why: z.string().max(300),
  vibes: z.array(z.string().max(24)).max(4).default([]),
});

/** A thing to do, for the group to swipe on. */
const plannedIdea = z.object({
  cityCode,
  title: z.string().min(1).max(120),
  tags: z.array(z.string().max(24)).max(4).default([]),
  why: z.string().max(300).nullish(),
});

/** Two to four sentences to the group about the plan. */
const summary = z.string().max(1200);
/** Short practical tips (visas, passes, seasons). */
const tips = z.array(z.string().max(300)).max(8).default([]);

/** The planner's answer, before the dates are worked out and anything is written. */
export const planSchema = z.object({
  summary,
  /** Cities in the order to visit them, with the nights each deserves. Must-do cities may be included. */
  cities: z.array(plannedCity).max(14),
  stays: z
    .array(
      plannedStay.extend({
        lat: z.number().min(-90).max(90).nullish(),
        lon: z.number().min(-180).max(180).nullish(),
      }),
    )
    .max(30),
  ideas: z
    .array(
      plannedIdea.extend({
        /** The place on Google Maps, from map grounding (filled in by Gadaboo, never by the model). */
        mapsUrl: z.string().nullish(),
      }),
    )
    .max(60),
  tips,
});
export type Plan = z.infer<typeof planSchema>;

/** The plan as the AI writes it: no pins and no Maps links (Gadaboo adds those from map grounding). */
export const planDraftSchema = z.object({
  summary,
  cities: z.array(plannedCity).max(14),
  stays: z.array(plannedStay).max(30),
  ideas: z.array(plannedIdea).max(60),
  tips,
});

export interface PlannerProgress {
  /** A short line about what the planner is doing now ("Comparing Kyoto and Osaka"). */
  (detail: string): void;
}

export interface Planner {
  kind: PlannerKind;
  model: string | null;
  /** `deadline` (epoch ms) is when the run's planning must be done; `signal` stops it early. */
  plan(input: PlannerInput, tools: PlannerTools, progress: PlannerProgress, limits: { deadline?: number; signal?: AbortSignal }): Promise<Plan>;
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
  /**
   * Ways to go, best first: mode, door-to-door hours and one-way cost per person (flights in the group's cabin), and
   * what the price rests on: "fare" (a Live fare), "link" (researched), or "formula" and "distance" (a rough guess).
   */
  options: { mode: string; hours: number; perPersonCad: number; priced: string }[];
}

/** What a planner can look up. Both planners use the same tools, so the rules planner sees what Gemini sees. */
export interface PlannerTools {
  searchPlaces(query: string): Promise<PlaceSummary[]>;
  citiesInCountry(countryIso: string, limit?: number): Promise<(PlaceSummary & { ideas: number })[]>;
  cityDetails(codes: string[]): Promise<CityDetails[]>;
  /** `from` may be "HOME" for the group's home city. */
  travel(from: string, to: string): Promise<TravelBetween | null>;
}
