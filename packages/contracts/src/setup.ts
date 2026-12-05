import type { z } from "zod";
import type { tripSetupBody } from "./schemas";

/** The quiz answers as stored on the trip. */
export type TripSetupAnswers = z.output<typeof tripSetupBody>;
export type TripSetupInput = z.input<typeof tripSetupBody>;

/** Who chose the cities, stays and ideas: Claude on Vertex AI, Claude through the Anthropic API, or the built-in rules. */
export type PlannerKind = "vertex" | "anthropic" | "rules";

export type SetupStepKey = "read" | "route" | "stays" | "ideas" | "flights" | "budget";
export type SetupStepStatus = "waiting" | "working" | "done" | "skipped";

export interface SetupStep {
  key: SetupStepKey;
  label: string;
  status: SetupStepStatus;
  detail?: string | null;
}

export interface SetupStop {
  stopId: string;
  cityCode: string;
  cityName: string;
  countryIso: string;
  nights: number;
  /** Arrival date. */
  arrive: string;
  /** Why the planner chose it, in a sentence. */
  why?: string | null;
  /** Titles of the must-dos this stop is there for. */
  mustDos: string[];
}

export interface SetupStay {
  areaId: string;
  cityCode: string;
  cityName: string;
  name: string;
  why: string;
  vibes: string[];
}

export interface SetupIdea {
  activityId: string;
  cityCode: string;
  title: string;
  why?: string | null;
}

export interface SetupFlight {
  kind: "out" | "between" | "home";
  from: string;
  to: string;
  km: number;
  /** Hours in the air, roughly. */
  hours: number;
  /** One way, per person, in the chosen cabin, CAD. An estimate. */
  perPersonCad: number;
  groupCad: number;
  cabin: string;
}

export interface TripSetupResult {
  planner: PlannerKind;
  /** The model that planned, when one did. */
  model?: string | null;
  /** Why the planner fell back to the rules, when it did. */
  fellBack?: string | null;
  /** A few sentences on the plan, for the trip overview. */
  summary: string;
  routeId: string;
  stops: SetupStop[];
  /** Cities there was no room for in the dates. */
  dropped: { cityCode: string; cityName: string }[];
  /** Must-dos outside the dates. */
  missed: string[];
  stays: SetupStay[];
  ideas: SetupIdea[];
  flights: SetupFlight[];
  estimate: {
    perPerson: number;
    low: number;
    high: number;
    group: number;
    travellers: number;
    budgetPerPerson: number | null;
    /** How far the estimate is over the budget per person; null when under or there is none. */
    overBy: number | null;
  };
  tips: string[];
  createdAt: string;
}

export interface TripSetupStatus {
  /** none: no quiz saved. ready: saved, not run. running, done, failed: the last run. */
  state: "none" | "ready" | "running" | "done" | "failed";
  answers?: TripSetupAnswers | null;
  steps: SetupStep[];
  result?: TripSetupResult | null;
  error?: string | null;
}
