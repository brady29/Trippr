import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";
import { num } from "./util";

export interface CountryCity {
  code: string;
  name: string;
  lat: number;
  lon: number;
  population: number | null;
  countryIso: string;
  countryName: string;
  ideas: number;
}

export interface StoredSetup {
  /** JSON: TripSetupAnswers. */
  answers: string | null;
  state: string | null;
  /** JSON: TripSetupResult. */
  result: string | null;
  error: string | null;
  /** The current (or last) run's id: only that run may write progress or its end. */
  run?: string | null;
  /** ISO time after which a run still marked running is taken to have stopped. */
  deadline?: string | null;
  /** JSON: SetupStep[], the run's progress. */
  steps?: string | null;
  /** JSON: TripSetupDraft, the run's first route while the planner works. */
  draft?: string | null;
}

export interface SetupClaim {
  runId: string;
  /** ISO time. */
  deadline: string;
  /** JSON: the fresh steps. */
  steps: string;
  /** JSON: new answers to plan from (saved with the claim); null keeps the saved ones. */
  answers?: string | null;
  /** ISO time; defaults to now. */
  now?: string;
}

/** Trip setup's answers, state and last result, kept on the Trip node. */
export function setupRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** The biggest cities of each country, with how many ideas trips have there. */
    async countryCities(isos: string[], perCountry = 12): Promise<CountryCity[]> {
      const rows = await db.query<CountryCity>(q("setup/country-cities"), { isos, perCountry }, read);
      return rows.map((r) => ({ ...r, lat: num(r.lat), lon: num(r.lon), population: r.population == null ? null : num(r.population), ideas: num(r.ideas) }));
    },

    async cityIdeas(codes: string[]): Promise<Map<string, number>> {
      const rows = await db.query<{ code: string; ideas: number }>(q("setup/city-ideas"), { codes }, read);
      return new Map(rows.map((r) => [r.code, num(r.ideas)]));
    },

    async countries(text: string): Promise<{ iso: string; name: string; cities: number }[]> {
      const rows = await db.query<{ iso: string; name: string; cities: number }>(q("setup/countries"), { q: text.trim().toLowerCase() }, read);
      return rows.map((r) => ({ ...r, cities: num(r.cities) }));
    },

    async get(tripId: string): Promise<StoredSetup | null> {
      const [row] = await db.query<StoredSetup>(q("setup/get"), { tripId }, { readOnly: true });
      return row ?? null;
    },

    /**
     * Starts a run: true when it got the trip, false when another run is going (says running and its deadline
     * hasn't passed). Saves the new answers, run id, deadline and fresh steps in the same statement.
     */
    async claim(tripId: string, input: SetupClaim): Promise<boolean> {
      const rows = await db.query(q("setup/claim"), {
        tripId,
        runId: input.runId,
        deadline: input.deadline,
        steps: input.steps,
        answers: input.answers ?? null,
        now: input.now ?? nowIso(),
      });
      return rows.length > 0;
    },

    /** Whether the run is still the trip's current one (no newer run took it over). */
    async owns(tripId: string, runId: string): Promise<boolean> {
      const rows = await db.query(q("setup/owns"), { tripId, runId }, read);
      return rows.length > 0;
    },

    /** A run's progress steps (JSON); false when the run is no longer the trip's current one. */
    async progress(tripId: string, runId: string, steps: string): Promise<boolean> {
      const rows = await db.query(q("setup/progress"), { tripId, runId, steps });
      return rows.length > 0;
    },

    /** A run's first route (JSON); false when the run is no longer the trip's current one. */
    async draft(tripId: string, runId: string, draft: string): Promise<boolean> {
      const rows = await db.query(q("setup/draft"), { tripId, runId, draft });
      return rows.length > 0;
    },

    /** How a run ended; false (and nothing written) when the run is no longer the trip's current one. */
    async finish(tripId: string, runId: string, input: { state: "done" | "failed"; steps: string; result?: string | null; error?: string | null }): Promise<boolean> {
      const rows = await db.query(q("setup/finish"), {
        tripId,
        runId,
        state: input.state,
        steps: input.steps,
        result: input.result ?? null,
        error: input.error ?? null,
        now: nowIso(),
      });
      return rows.length > 0;
    },
  };
}
