import type { SetupStep, SetupStepKey, TripSetupDraft, TripSetupResult, TripSetupStatus } from "@gadaboo/contracts";
import type { StoredSetup } from "../../repositories/setup";
import type { SavedAnswers } from "./types";

/**
 * Trip setup's progress, kept on the Trip so any API instance can answer a status poll. Pure: what the steps
 * become after an event, and what a stored run reads as at a given time.
 */

const STEP_LABEL: Record<SetupStepKey, string> = {
  read: "Reading your answers",
  route: "Drafting a route",
  stays: "Finding places to stay",
  ideas: "Picking things to do",
  flights: "Estimating flights",
  budget: "Checking the budget",
};
export const STEP_ORDER: SetupStepKey[] = ["read", "route", "stays", "ideas", "flights", "budget"];

export const freshSteps = (): SetupStep[] => STEP_ORDER.map((key) => ({ key, label: STEP_LABEL[key], status: "waiting", detail: null }));

/** How long after the planner's time limit a run still counts as going (writing the plan takes a while too). */
export const SETUP_GRACE_MS = 60_000;

/** What a stored run reads as once its deadline has passed without an end: its instance stopped. */
export const STOPPED_MESSAGE = "Setup stopped before it finished";

export interface StepEvent {
  key: SetupStepKey;
  status: SetupStep["status"];
  /** Left out: the detail stays as it was. */
  detail?: string | null;
}

/** "status": a step moved on (worth writing now). "detail": only its detail changed. "none": nothing changed. */
export type StepChange = "status" | "detail" | "none";

const RANK: Record<SetupStep["status"], number> = { waiting: 0, working: 1, done: 2, skipped: 2 };

/**
 * The steps after an event. Steps only move forward (waiting, working, then done or skipped): an event that would
 * take a step back, or touch one that has finished, is ignored (a planner that was given up on can still report).
 */
export function advance(steps: readonly SetupStep[], event: StepEvent): { steps: SetupStep[]; change: StepChange } {
  const at = steps.findIndex((s) => s.key === event.key);
  const current = steps[at];
  if (!current) return { steps: [...steps], change: "none" };
  const from = RANK[current.status];
  const to = RANK[event.status];
  if (to < from || from === 2) return { steps: [...steps], change: "none" };
  const detail = event.detail === undefined ? current.detail : event.detail;
  const change: StepChange = event.status !== current.status ? "status" : detail !== current.detail ? "detail" : "none";
  if (change === "none") return { steps: [...steps], change };
  const next = [...steps];
  next[at] = { ...current, status: event.status, detail };
  return { steps: next, change };
}

function parseSteps(json: string | null | undefined): SetupStep[] | null {
  if (!json) return null;
  try {
    const steps = JSON.parse(json) as unknown;
    return Array.isArray(steps) && steps.length ? (steps as SetupStep[]) : null;
  } catch {
    return null;
  }
}

function parseDraft(json: string | null | undefined): TripSetupDraft | null {
  if (!json) return null;
  try {
    const draft = JSON.parse(json) as TripSetupDraft | null;
    return draft && typeof draft.routeId === "string" && Array.isArray(draft.stops) ? draft : null;
  } catch {
    return null;
  }
}

/** Whether a stored run is still going at `now`: it says running and its deadline hasn't passed. */
export function isLive(stored: Pick<StoredSetup, "state" | "deadline">, now: Date): boolean {
  if (stored.state !== "running" || !stored.deadline) return false;
  const deadline = Date.parse(stored.deadline);
  return Number.isFinite(deadline) && now.getTime() < deadline;
}

/** What the trip's setup reads as at `now`, from storage alone. */
export function statusOf(stored: StoredSetup, now: Date): TripSetupStatus {
  const saved = (stored.state ?? (stored.answers ? "ready" : "none")) as TripSetupStatus["state"];
  const stopped = saved === "running" && !isLive(stored, now);
  const state: TripSetupStatus["state"] = stopped ? "failed" : saved;
  const steps =
    state === "running" || state === "failed"
      ? (parseSteps(stored.steps) ?? freshSteps())
      : state === "done"
        ? (parseSteps(stored.steps) ?? freshSteps().map((s) => ({ ...s, status: "done" as const })))
        : freshSteps();
  return {
    state,
    answers: stored.answers ? (JSON.parse(stored.answers) as SavedAnswers) : null,
    steps,
    result: stored.result ? (JSON.parse(stored.result) as TripSetupResult) : null,
    // The draft is the run's to show while it goes, and what's left of it if it failed; a done run has its result.
    draft: state === "running" || state === "failed" ? parseDraft(stored.draft) : null,
    error: stopped ? STOPPED_MESSAGE : stored.error,
  };
}
