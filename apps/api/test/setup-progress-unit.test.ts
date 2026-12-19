import type { SetupStep } from "@gadaboo/contracts";
import { describe, expect, it } from "vitest";
import type { StoredSetup } from "../src/repositories/setup";
import { advance, freshSteps, statusOf, STOPPED_MESSAGE } from "../src/services/setup/progress";

const NOW = new Date("2027-01-10T12:00:00.000Z");
const answers = JSON.stringify({ cityCodes: ["TYO"], countries: [], interests: [], pace: "balanced", budget: { mode: "flexible" } });

const working = (): SetupStep[] => {
  let steps = freshSteps();
  steps = advance(steps, { key: "read", status: "done", detail: "2 travellers" }).steps;
  return advance(steps, { key: "route", status: "working", detail: "Asking the trip planner" }).steps;
};

const stored = (over: Partial<StoredSetup>): StoredSetup => ({ answers, state: null, result: null, error: null, run: null, deadline: null, steps: null, ...over });

describe("statusOf", () => {
  it("reads a run before its deadline as running, with its stored steps", () => {
    const steps = working();
    const s = statusOf(stored({ state: "running", run: "su_1", deadline: "2027-01-10T12:05:00.000Z", steps: JSON.stringify(steps) }), NOW);
    expect(s.state).toBe("running");
    expect(s.error).toBeNull();
    expect(s.steps).toEqual(steps);
    expect(s.answers).toMatchObject({ cityCodes: ["TYO"] });
  });

  it("reads a run past its deadline (or with none) as failed: it stopped before it finished", () => {
    const steps = working();
    for (const deadline of ["2027-01-10T11:59:59.999Z", "2027-01-10T12:00:00.000Z", null]) {
      const s = statusOf(stored({ state: "running", run: "su_1", deadline, steps: JSON.stringify(steps) }), NOW);
      expect(s.state).toBe("failed");
      expect(s.error).toBe(STOPPED_MESSAGE);
      expect(s.steps).toEqual(steps);
    }
  });

  it("shows a run's draft while it runs and once it failed, never once it is done", () => {
    const draft = { routeId: "r_1", planner: "rules", summary: "A first draft", stops: [{ stopId: "s_1", cityCode: "TYO", cityName: "Tokyo", countryIso: "JP", nights: 7, arrive: "2027-05-01", why: null, mustDos: [] }], createdAt: "2027-01-10T11:59:00.000Z" };
    const json = JSON.stringify(draft);
    expect(statusOf(stored({ state: "running", run: "su_1", deadline: "2027-01-10T12:05:00.000Z", steps: JSON.stringify(working()), draft: json }), NOW).draft).toEqual(draft);
    expect(statusOf(stored({ state: "failed", error: "The planner broke", draft: json }), NOW).draft).toEqual(draft);
    // A run whose instance went away is failed, and what it drafted is still there to open.
    expect(statusOf(stored({ state: "running", run: "su_1", deadline: "2027-01-10T11:00:00.000Z", draft: json }), NOW).draft).toEqual(draft);
    expect(statusOf(stored({ state: "done", result: JSON.stringify({ summary: "A plan", routeId: "r_1" }), draft: json }), NOW).draft).toBeNull();
    // A run that hasn't drafted yet, or a draft that can't be read, is no draft.
    expect(statusOf(stored({ state: "running", run: "su_1", deadline: "2027-01-10T12:05:00.000Z" }), NOW).draft).toBeNull();
    expect(statusOf(stored({ state: "running", run: "su_1", deadline: "2027-01-10T12:05:00.000Z", draft: "{oops" }), NOW).draft).toBeNull();
  });

  it("passes done and failed through, with their result and error", () => {
    const result = { summary: "A plan", routeId: "r_1" };
    const done = freshSteps().map((s) => ({ ...s, status: s.key === "stays" ? ("skipped" as const) : ("done" as const) }));
    // Past the deadline makes no difference once the run has ended.
    const d = statusOf(stored({ state: "done", result: JSON.stringify(result), deadline: "2027-01-10T11:00:00.000Z", steps: JSON.stringify(done) }), NOW);
    expect(d).toMatchObject({ state: "done", result, error: null, steps: done });
    const f = statusOf(stored({ state: "failed", error: "The planner broke", result: JSON.stringify(result), deadline: "2027-01-10T13:00:00.000Z" }), NOW);
    expect(f).toMatchObject({ state: "failed", error: "The planner broke", result });
    expect(f.steps).toEqual(freshSteps());
  });

  it("shows a done run saved before steps were stored as all done, and ready or none as fresh", () => {
    expect(statusOf(stored({ state: "done" }), NOW).steps.every((s) => s.status === "done")).toBe(true);
    expect(statusOf(stored({}), NOW)).toMatchObject({ state: "ready", steps: freshSteps() });
    expect(statusOf(stored({ answers: null }), NOW)).toMatchObject({ state: "none", answers: null });
  });
});

describe("advance", () => {
  it("moves a step forward and says whether its status or only its detail changed", () => {
    const a = advance(freshSteps(), { key: "route", status: "working", detail: "Choosing cities" });
    expect(a.change).toBe("status");
    expect(a.steps.find((s) => s.key === "route")).toMatchObject({ status: "working", detail: "Choosing cities" });
    const b = advance(a.steps, { key: "route", status: "working", detail: "Looking at Osaka" });
    expect(b.change).toBe("detail");
    expect(b.steps.find((s) => s.key === "route")!.detail).toBe("Looking at Osaka");
    expect(advance(b.steps, { key: "route", status: "working", detail: "Looking at Osaka" }).change).toBe("none");
    // A left-out detail stays as it was.
    expect(advance(b.steps, { key: "route", status: "done" }).steps.find((s) => s.key === "route")).toMatchObject({ status: "done", detail: "Looking at Osaka" });
  });

  it("never moves a step back, nor changes one that has finished", () => {
    const steps = working();
    const back = advance(steps, { key: "read", status: "working", detail: "again" });
    expect(back.change).toBe("none");
    expect(back.steps).toEqual(steps);
    const done = advance(steps, { key: "route", status: "done", detail: "3 stops" }).steps;
    expect(advance(done, { key: "route", status: "working", detail: "a late planner" }).change).toBe("none");
    expect(advance(done, { key: "route", status: "done", detail: "changed" }).change).toBe("none");
    expect(advance(done, { key: "route", status: "skipped" }).change).toBe("none");
    expect(advance(steps, { key: "stays", status: "waiting" }).change).toBe("none");
  });

  it("leaves the steps it was given alone", () => {
    const steps = freshSteps();
    const copy = structuredClone(steps);
    advance(steps, { key: "read", status: "done", detail: "x" });
    expect(steps).toEqual(copy);
  });
});
